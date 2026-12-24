import { useRef, useState } from "react";
import { Routine, Schedule, Connection, newId, routineLabels, scheduleLabel, isClaudeCodeUrl, isCodexUrl, isLoopbackEndpoint } from "../lib/store";
import { confirmDialog } from "../lib/confirm";
import SelectField from "./SelectField";
import Switch from "./Switch";
import Row, { action, cancelAction, field, segment, SettingsBack, SettingsHeading } from "./SettingsRow";
import { useEscapeHold } from "../lib/escape";
import { confirmDiscard, heldForm, useHeldForm, useReturnFocus } from "../lib/settingsForm";

interface Props {
  active: boolean;
  initialId?: string;
  routines: Routine[];
  connections: Connection[];
  activeConnectionId?: string;
  onChange: (r: Routine[]) => void;
  onRunNow: (r: Routine) => void;
  parseRoutine: (description: string, connectionId: string) => Promise<Partial<Routine> | null>;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type Draft = {
  id?: string;
  name: string;
  prompt: string;
  kind: Schedule["kind"];
  everyMinutes: number;
  time: string;
  days: number[];
  connectionId: string;
  model?: string;
};

const emptyDraft = (connectionId: string): Draft => ({
  name: "",
  prompt: "",
  kind: "daily",
  everyMinutes: 60,
  time: "09:00",
  days: [1, 2, 3, 4, 5],
  connectionId,
});

function editDraft(r: Routine, connectionId: string): Draft {
  const s = r.schedule;
  return {
    id: r.id,
    name: r.name,
    prompt: r.prompt,
    kind: s?.kind ?? "interval",
    everyMinutes: s?.kind === "interval" ? s.everyMinutes : r.everyMinutes || 60,
    time: s && s.kind !== "interval" ? s.time : "09:00",
    days: s?.kind === "weekly" ? s.days : [1, 2, 3, 4, 5],
    connectionId: r.connectionId ?? connectionId,
    model: r.model,
  };
}

export default function RoutinesPage({
  initialId,
  active,
  routines,
  connections,
  activeConnectionId,
  onChange,
  onRunNow,
  parseRoutine,
}: Props) {
  const defaultConnectionId = activeConnectionId ?? connections[0]?.id ?? "";
  const initial = routines.find(r => r.id === initialId);
  const [kept] = useState(() => initial ? undefined : heldForm<{ draft: Draft; start: Draft; desc: string }>("routine"));
  const [creating, setCreating] = useState(!!initial || !!kept);
  useEscapeHold(active && creating);
  const [draft, setDraft] = useState(() => kept?.draft ?? (initial ? editDraft(initial, defaultConnectionId) : emptyDraft(defaultConnectionId)));
  const [start, setStart] = useState(kept?.start ?? draft);
  const [desc, setDesc] = useState(kept?.desc ?? "");
  const dirty = creating && (!!desc.trim() || JSON.stringify(draft) !== JSON.stringify(start));
  useReturnFocus(creating ? draft.id ?? "new" : null);
  useHeldForm("routine", dirty && { draft, start, desc });
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState("");

  const generation = useRef(0);
  if (!active) return null;

  const invalidateGeneration = () => {
    generation.current++;
    setGenerating(false);
  };
  const problemFor = (id?: string) => {
    const conn = connections.find((c) => c.id === (id || activeConnectionId));
    if (!conn) return connections.length ? "Open this routine and choose a connection under Run on." : "Add a connection in Settings → Connections.";
    if (isCodexUrl(conn.baseUrl)) return "Codex does not support scheduled runs. Choose Claude Code or an API connection.";
    if (!isClaudeCodeUrl(conn.baseUrl) && ((!conn.apiKey && !isLoopbackEndpoint(conn.baseUrl)) || !conn.model || !conn.baseUrl)) return "Complete this connection in Settings → Connections.";
    return "";
  };
  const openForm = (next: Draft) => {
    invalidateGeneration();
    setDraft(next);
    setStart(next);
    setDesc("");
    setGenError("");
    setCreating(true);
  };
  const openNew = () => openForm(emptyDraft(defaultConnectionId));
  const openEdit = (r: Routine) => openForm(editDraft(r, defaultConnectionId));
  const leave = async () => {
    if (!dirty || await confirmDiscard("routine")) setCreating(false);
  };

  const problem = problemFor(draft.connectionId);
  const selected = connections.find(c => c.id === draft.connectionId);
  const model = draft.model || selected?.model;
  const generate = async () => {
    if (!desc.trim() || generating || problem || !selected) return;
    const request = ++generation.current;
    setGenerating(true);
    setGenError("");
    try {
      const parsed = await parseRoutine(desc.trim(), selected.id);
      if (request !== generation.current) return;
      if (!parsed) {
        setGenError("Could not read a routine from that. Try naming the task and a time.");
        return;
      }
      const s = parsed.schedule;
      setDraft((d) => ({
        ...d,
        name: parsed.name || d.name,
        prompt: parsed.prompt || d.prompt,
        kind: s?.kind ?? d.kind,
        everyMinutes: s?.kind === "interval" ? s.everyMinutes : d.everyMinutes,
        time: s && s.kind !== "interval" ? s.time : d.time,
        days: s?.kind === "weekly" ? s.days : d.days,
      }));
    } catch (e) {
      if (request === generation.current) setGenError(String((e as Error)?.message || e));
    } finally {
      if (request === generation.current) setGenerating(false);
    }
  };

  const buildSchedule = (d: Draft): Schedule =>
    d.kind === "interval"
      ? { kind: "interval", everyMinutes: Math.max(1, d.everyMinutes) }
      : d.kind === "daily"
      ? { kind: "daily", time: d.time }
      : { kind: "weekly", time: d.time, days: d.days };

  const scheduleError = draft.kind === "interval"
    ? (!Number.isSafeInteger(draft.everyMinutes) || draft.everyMinutes < 1 ? "Enter a whole number of minutes, at least 1." : "")
    : !/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time) ? "Choose a time."
    : draft.kind === "weekly" && !draft.days.length ? "Select at least one day." : "";
  const labels = routineLabels(routines);
  const nameTaken = routines.some((r) => r.id !== draft.id && r.name.trim().toLowerCase() === draft.name.trim().toLowerCase());
  const ready = !!draft.name.trim() && !!draft.prompt.trim() && !scheduleError && !problem && !generating;
  const save = () => {
    if (!ready) return;
    const schedule = buildSchedule(draft);
    const conn = connections.find((c) => c.id === draft.connectionId);
    const old = routines.find((r) => r.id === draft.id);
    const same = old && JSON.stringify(schedule) === JSON.stringify(buildSchedule(editDraft(old, "")));
    const routine: Routine = {
      id: draft.id ?? newId(),
      name: draft.name.trim(),
      prompt: draft.prompt.trim(),
      everyMinutes: schedule.kind === "interval" ? schedule.everyMinutes : 60,
      schedule,
      connectionId: draft.connectionId || undefined,
      model: draft.model || conn?.model,
      lastRun: old?.lastRun ?? null,
      since: same ? old.since : Date.now(),
      enabled: old?.enabled ?? true,
    };
    onChange(draft.id ? routines.map((r) => (r.id === draft.id ? routine : r)) : [...routines, routine]);
    setCreating(false);
  };

  const toggle = (id: string) => onChange(routines.map((r) => (r.id === id ? { ...r, enabled: !r.enabled, ...(r.enabled ? {} : { since: Date.now() }) } : r)));
  const remove = async (r: Routine) => {
    if (!(await confirmDialog(`Delete routine "${labels.get(r.id) ?? r.name}"?`))) return false;
    onChange(routines.filter((x) => x.id !== r.id));
    return true;
  };

  const toggleDay = (day: number) =>
    setDraft((d) => ({ ...d, days: d.days.includes(day) ? d.days.filter((x) => x !== day) : [...d.days, day] }));

  if (!creating)
    return (
      <div>
        <div className="mb-2 flex items-center gap-2">
          <SettingsHeading>Routines</SettingsHeading>
          <button data-new-item onClick={openNew} className={action}>
            New routine
          </button>
        </div>
        <p className="pb-2 text-[0.8125rem] text-[var(--txt-dim)]">
          Prompts Alter runs on a schedule while it is open. Each run lands as its own chat under the routine in the sidebar. You can also create one by telling Alter in a chat, like "every weekday at 9am, write a short plan for my day".
        </p>
        {routines.length === 0 && <p className="py-8 text-center text-[0.8125rem] text-[var(--txt-dim)]">No routines yet.</p>}
        {routines.map((r) => (
          <div key={r.id} className="group flex items-center gap-4 border-b border-[var(--bd-soft)] py-3.5 last:border-b-0">
            <button data-item={r.id} onClick={() => openEdit(r)} className="min-w-0 flex-1 text-left">
              <span className={`block [overflow-wrap:anywhere] text-sm ${r.enabled ? "text-[var(--txt)]" : "text-[var(--txt-dim)]"}`}>{labels.get(r.id) ?? r.name}</span>
              {labels.has(r.id) && <span title={r.prompt} className="mt-0.5 line-clamp-2 text-[0.8125rem] text-[var(--txt-dim)] [overflow-wrap:anywhere]">{r.prompt}</span>}
              {problemFor(r.connectionId) && <span className="mt-0.5 block text-xs text-[var(--danger)]">{problemFor(r.connectionId)}</span>}
              <span className="mt-0.5 block text-[0.8125rem] text-[var(--txt-dim)]">
                {scheduleLabel(r)}
                {r.enabled ? "" : " · paused"}
                {r.lastRun ? ` · last run ${new Date(r.lastRun).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : " · not run yet"}
              </span>
            </button>
            <button
              disabled={!!problemFor(r.connectionId) && !connections.some((c) => c.id === r.connectionId && isCodexUrl(c.baseUrl))}
              title={problemFor(r.connectionId) || undefined}
              onClick={() => onRunNow(r)}
              className="min-h-7 shrink-0 rounded-md px-2 py-0.5 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Run now
            </button>
            <Switch on={r.enabled} onChange={() => toggle(r.id)} title={labels.get(r.id) ?? r.name} />
          </div>
        ))}
      </div>
    );

  return (
    <div onChangeCapture={generating ? invalidateGeneration : undefined}>
      <div className="mb-1 flex items-center gap-2">
        <SettingsBack label="Back to routines" onBack={() => void leave()} />
        <SettingsHeading>{draft.id ? "Edit routine" : "New routine"}</SettingsHeading>
      </div>
      <Row title={<label htmlFor="routine-description">Describe it</label>} desc={problem || !selected ? "Choose Claude Code or an API under Run on to fill in the schedule." : `${selected.name} will turn your description into a schedule. You can edit it before saving.`}>
        <div className="flex gap-2">
          <input
            id="routine-description"
            autoFocus={!draft.id}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && generate()}
            placeholder="every weekday at 9am, write a short plan for my day"
            className={`${field} min-w-0 flex-1`}
          />
          <button onClick={generate} disabled={generating || !desc.trim() || !!problem || !selected} className={action}>
            {generating ? "Filling in…" : "Fill in"}
          </button>
        </div>
        {genError && <p className="mt-2 text-xs text-[var(--danger)]">{genError}</p>}
      </Row>
      <Row
        title={<label htmlFor="routine-name">Name</label>}
        desc={nameTaken ? "Another routine has this name. Pick a different name to tell them apart." : undefined}
        control={<input id="routine-name" autoFocus={!!draft.id} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Morning plan" className={field} />}
      />
      <Row title={<label htmlFor="routine-prompt">Instructions</label>} desc="What Alter should do on each run.">
        <textarea id="routine-prompt" value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} rows={5} placeholder="Write a short plan for my day, with the three things to decide first." className={`${field} resize-none leading-[1.5]`} />
      </Row>
      <Row
        title="Schedule"
        desc={scheduleError || scheduleLabel({ schedule: buildSchedule(draft), everyMinutes: draft.everyMinutes } as Routine)}
        control={
          <div className="grid grid-cols-3 gap-0.5 rounded-lg border border-[var(--bd)] p-0.5">
            {(
              [
                ["interval", "Every"],
                ["daily", "Daily"],
                ["weekly", "Weekly"],
              ] as const
            ).map(([k, text]) => (
              <button key={k} aria-pressed={draft.kind === k} onClick={() => { invalidateGeneration(); setDraft({ ...draft, kind: k }); }} className={segment(draft.kind === k)}>
                {text}
              </button>
            ))}
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-[var(--txt-dim)]">
          {draft.kind === "interval" ? (
            <>
              <span>Every</span>
              <input
                type="number"
                min={1}
                value={draft.everyMinutes || ""}
                onChange={(e) => setDraft({ ...draft, everyMinutes: Number(e.target.value) })}
                aria-label="Interval in minutes"
                className={`${field} max-w-20`}
              />
              <span>minutes</span>
            </>
          ) : (
            <>
              <span>At</span>
              <input type="time" aria-label="Run time" value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value })} className={`${field} h-[calc(2rem+2px)] max-w-36`} />
            </>
          )}
          {draft.kind === "weekly" && (
            <div className="grid max-w-full grid-cols-7 gap-0.5 rounded-lg border border-[var(--bd)] p-0.5">
              {DAYS.map((d, i) => (
                <button key={i} aria-pressed={draft.days.includes(i)} onClick={() => { invalidateGeneration(); toggleDay(i); }} className={segment(draft.days.includes(i))}>
                  {d}
                </button>
              ))}
            </div>
          )}
        </div>
      </Row>
      {connections.length > 0 && (
        <Row
          title="Run on"
          desc={(selected ? problem : "Choose a connection.") || `${model && model !== "claude-code" ? `Model: ${model}. ` : ""}${selected && isClaudeCodeUrl(selected.baseUrl)
            ? "Scheduled runs can't ask for approval, so steps that need it are refused."
            : "Scheduled runs answer from the instructions and your saved memories, without tools or files."} Run now works like a normal chat.`}
          control={
            <SelectField title="Run on" value={draft.connectionId} className="w-48 min-[920px]:w-72"
              onChange={connectionId => { invalidateGeneration(); setGenError(""); setDraft({ ...draft, connectionId, model: undefined }); }}
              options={[
                ...(!connections.some(c => c.id === draft.connectionId)
                  ? [{ value: draft.connectionId, label: "Connection unavailable", disabled: true }] : []),
                ...connections.map(c => ({
                  value: c.id,
                  label: c.name + (isCodexUrl(c.baseUrl) ? " (manual only)" : ""),
                  disabled: !!problemFor(c.id),
                })),
              ]}
            />
          }
        />
      )}
      {!connections.length && <p role="alert" className="mt-2 text-xs text-[var(--danger)]">{problem}</p>}
      {draft.id && (
        <Row
          title="Delete routine"
          desc="Its past runs stay in the sidebar as normal chats."
          control={
            <button
              onClick={async () => {
                const r = routines.find((x) => x.id === draft.id);
                if (r && (await remove(r))) setCreating(false);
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
          {draft.id ? "Save changes" : "Create routine"}
        </button>
      </div>
    </div>
  );
}
