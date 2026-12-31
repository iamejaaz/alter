import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Routine, Schedule, Connection, Project, isCodexUrl, newId, routineLabels, routineProblem, scheduleLabel } from "../lib/store";
import { confirmDialog } from "../lib/confirm";
import { placeLabel, routinePlace, scheduleReader } from "../lib/routinePlace";
import { baseName, projectLabel } from "../lib/chatProject";
import { pickFolder } from "../lib/tools";
import SelectField from "./SelectField";
import Switch from "./Switch";
import Row, { action, cancelAction, field, segment, SettingsBack, SettingsHeading } from "./SettingsRow";
import { composing, useEscapeHold } from "../lib/escape";
import { confirmDiscard, heldForm, useHeldForm, useReturnFocus } from "../lib/settingsForm";

interface Props {
  active: boolean;
  initial?: { id: string };
  routines: Routine[];
  projects: Project[];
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
  mode: NonNullable<Routine["mode"]>;
  projectId?: string;
  folder?: string;
  keepChat: boolean;
};

const emptyDraft = (connectionId: string): Draft => ({
  name: "",
  prompt: "",
  kind: "daily",
  everyMinutes: 60,
  time: "09:00",
  days: [1, 2, 3, 4, 5],
  connectionId,
  mode: "ask",
  keepChat: false,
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
    mode: r.mode ?? "ask",
    projectId: r.projectId,
    folder: r.folder,
    keepChat: !!r.keepChat,
  };
}

export default function RoutinesPage({
  initial: asked,
  active,
  routines,
  projects,
  connections,
  activeConnectionId,
  onChange,
  onRunNow,
  parseRoutine,
}: Props) {
  const defaultConnectionId = activeConnectionId ?? connections[0]?.id ?? "";
  const initial = routines.find(r => r.id === asked?.id);
  const [kept] = useState(() => initial ? undefined : heldForm<{ draft: Draft; start: Draft; desc: string }>("routine"));
  const [creating, setCreating] = useState(!!initial || !!kept);
  useEscapeHold(active && creating, () => void leave());
  const [draft, setDraft] = useState(() => kept?.draft ?? (initial ? editDraft(initial, defaultConnectionId) : emptyDraft(defaultConnectionId)));
  const [start, setStart] = useState(kept?.start ?? draft);
  const [desc, setDesc] = useState(kept?.desc ?? "");
  const dirty = creating && (!!desc.trim() || JSON.stringify(draft) !== JSON.stringify(start));
  useReturnFocus(creating ? draft.id ?? "new" : null);
  useHeldForm("routine", dirty && { draft, start, desc });
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState("");
  const [unreadableRuns, setUnreadableRuns] = useState<string | null>(null);
  useEffect(() => {
    if (!creating) void invoke<string | null>("unreadable_routine_runs").then(setUnreadableRuns).catch(() => {});
  }, [creating]);

  const generation = useRef(0);
  const opened = useRef(asked);
  useEffect(() => {
    if (!asked || opened.current === asked) return;
    opened.current = asked;
    void (async () => {
      if (initial && (!dirty || await confirmDiscard("routine"))) openEdit(initial);
    })();
  }, [asked]);

  const invalidateGeneration = () => {
    generation.current++;
    setGenerating(false);
  };
  const problemFor = (id?: string) => routineProblem(connections, id || activeConnectionId);
  const placeProblem = (r: Routine) => routinePlace(r, projects).problem || r.problem;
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

  if (!active) return null;

  const problem = problemFor(draft.connectionId);
  const selected = connections.find(c => c.id === draft.connectionId);
  const model = draft.model || selected?.model;
  const canRead = connections.some(c => !isCodexUrl(c.baseUrl));
  const reader = problem ? undefined : scheduleReader(connections, draft.connectionId);
  const generate = async () => {
    if (!desc.trim() || generating || !reader) return;
    const request = ++generation.current;
    setGenerating(true);
    setGenError("");
    try {
      const parsed = await parseRoutine(desc.trim(), reader.id);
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
  const { problem: placeError, ...place } = routinePlace(draft, projects);
  const choosePlace = async (value: string) => {
    if (value === "folder") return;
    if (value !== "pick") return setDraft((d) => ({ ...d, projectId: value.replace("project:", "") || undefined, folder: undefined }));
    const folder = await pickFolder().catch(() => null);
    if (folder) setDraft((d) => ({ ...d, projectId: undefined, folder }));
  };
  const labels = routineLabels(routines);
  const nameTaken = routines.some((r) => r.id !== draft.id && r.name.trim().toLowerCase() === draft.name.trim().toLowerCase());
  const ready = !!draft.name.trim() && !!draft.prompt.trim() && !scheduleError && !problem && !placeError && !generating;
  const save = () => {
    if (!ready) return;
    const schedule = buildSchedule(draft);
    const conn = connections.find((c) => c.id === draft.connectionId);
    const old = routines.find((r) => r.id === draft.id);
    const same = old && JSON.stringify(schedule) === JSON.stringify(buildSchedule(editDraft(old, "")));
    const model = draft.model || conn?.model;
    const sameChat = old && old.connectionId === (draft.connectionId || undefined) && old.model === model && old.projectId === draft.projectId && old.folder === draft.folder;
    const routine: Routine = {
      id: draft.id ?? newId(),
      name: draft.name.trim(),
      prompt: draft.prompt.trim(),
      everyMinutes: schedule.kind === "interval" ? schedule.everyMinutes : 60,
      schedule,
      connectionId: draft.connectionId || undefined,
      model,
      mode: draft.mode,
      projectId: draft.projectId,
      folder: draft.folder,
      keepChat: draft.keepChat || undefined,
      chatId: draft.keepChat && sameChat ? old.chatId : undefined,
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
          Prompts Alter runs on a schedule while it is open. Runs show under the routine in the sidebar. {canRead && <>You can also create one by telling Alter in a Claude Code or API chat, like "every weekday at 9am, write a short plan for my day".</>}
        </p>
        {unreadableRuns && (
          <p role="alert" className="pb-2 text-[0.8125rem] text-[var(--danger)] [overflow-wrap:anywhere]">
            Scheduled runs are paused, because Alter cannot read when they last ran. Delete {unreadableRuns} to start them again. A routine that already ran today may then run once more.
          </p>
        )}
        {routines.length === 0 && <p className="py-8 text-center text-[0.8125rem] text-[var(--txt-dim)]">No routines yet.</p>}
        {routines.map((r) => (
          <div key={r.id} className="group flex items-center gap-4 border-b border-[var(--bd-soft)] py-3.5 last:border-b-0">
            <button data-item={r.id} onClick={() => openEdit(r)} className="min-w-0 flex-1 text-left">
              <span className={`block [overflow-wrap:anywhere] text-sm ${r.enabled ? "text-[var(--txt)]" : "text-[var(--txt-dim)]"}`}>{labels.get(r.id) ?? r.name}</span>
              {labels.has(r.id) && <span title={r.prompt} className="mt-0.5 line-clamp-2 text-[0.8125rem] text-[var(--txt-dim)] [overflow-wrap:anywhere]">{r.prompt}</span>}
              {problemFor(r.connectionId) && <span className="mt-0.5 block text-xs text-[var(--danger)]">{problemFor(r.connectionId)}</span>}
              {!problemFor(r.connectionId) && placeProblem(r) && <span className="mt-0.5 block text-xs text-[var(--danger)] [overflow-wrap:anywhere]">{placeProblem(r)}</span>}
              <span className="mt-0.5 block text-[0.8125rem] text-[var(--txt-dim)]">
                {scheduleLabel(r)}
                {placeLabel(r, projects) && ` · ${placeLabel(r, projects)}`}
                {r.enabled ? "" : " · paused"}
                {r.lastRun ? ` · last run ${new Date(r.lastRun).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : " · not run yet"}
              </span>
            </button>
            <button
              disabled={!!problemFor(r.connectionId)}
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
      <Row title={<label htmlFor="routine-description">Describe it</label>} desc={!reader ? canRead ? "Choose Claude Code or an API under Run on to fill in the schedule." : "Filling in needs a Claude Code or API connection. Set the schedule below." : `${reader.name} will turn your description into a schedule. You can edit it before saving.`}>
        <div className="flex gap-2">
          <input
            id="routine-description"
            autoFocus={!draft.id}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !composing(e.nativeEvent) && generate()}
            placeholder="every weekday at 9am, write a short plan for my day"
            className={`${field} min-w-0 flex-1`}
          />
          <button onClick={generate} disabled={generating || !desc.trim() || !reader} className={action}>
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
                ["interval", "Interval"],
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
          desc={(selected ? problem : "Choose a connection.") || (model && model !== "claude-code" ? `Model: ${model}.` : undefined)}
          control={
            <SelectField title="Run on" value={draft.connectionId} className="w-48 min-[920px]:w-72"
              onChange={connectionId => { invalidateGeneration(); setGenError(""); setDraft({ ...draft, connectionId, model: undefined }); }}
              options={[
                ...(!connections.some(c => c.id === draft.connectionId)
                  ? [{ value: draft.connectionId, label: "Connection unavailable", disabled: true }] : []),
                ...connections.map(c => ({
                  value: c.id,
                  label: c.name,
                  disabled: !!problemFor(c.id),
                })),
              ]}
            />
          }
        />
      )}
      <Row
        title="Project or folder"
        desc={placeError || (place.folder ? <span className="font-mono text-xs">{place.folder}</span> : draft.projectId ? "This project has no folder. Its instructions still apply." : "Pick one if the task works with files there.")}
        control={
          <SelectField title="Project or folder" value={draft.projectId ? `project:${draft.projectId}` : draft.folder ? "folder" : ""} className="w-48 min-[920px]:w-72"
            onChange={(value) => void choosePlace(value)}
            options={[
              { value: "", label: "None" },
              ...(placeError ? [{ value: `project:${draft.projectId}`, label: "Project unavailable", disabled: true }] : []),
              ...projects.map((p) => ({ value: `project:${p.id}`, label: projectLabel(p, projects) })),
              ...(draft.folder ? [{ value: "folder", label: baseName(draft.folder) || draft.folder }] : []),
              { value: "pick", label: "Choose a folder…", action: true },
            ]}
          />
        }
      />
      <Row
        title="Chat"
        desc={draft.keepChat ? "Every run continues the same chat, so it can use what earlier runs found." : "Every run starts a new chat."}
        control={
          <div className="grid grid-cols-2 gap-0.5 rounded-lg border border-[var(--bd)] p-0.5">
            {([[false, "New each time"], [true, "Keep one"]] as const).map(([keepChat, text]) => (
              <button key={text} aria-pressed={draft.keepChat === keepChat} onClick={() => setDraft({ ...draft, keepChat })} className={segment(draft.keepChat === keepChat)}>
                {text}
              </button>
            ))}
          </div>
        }
      />
      <Row
        title="Permissions"
        desc={draft.mode === "auto"
          ? "Each run uses its tools without asking, even when you are away."
          : "Each run waits for your approval when a step needs it. Alter notifies you."}
        control={
          <div className="grid grid-cols-2 gap-0.5 rounded-lg border border-[var(--bd)] p-0.5">
            {([["ask", "Ask first"], ["auto", "Auto"]] as const).map(([mode, text]) => (
              <button key={mode} aria-pressed={draft.mode === mode} onClick={() => setDraft({ ...draft, mode })} className={segment(draft.mode === mode)}>
                {text}
              </button>
            ))}
          </div>
        }
      />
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
