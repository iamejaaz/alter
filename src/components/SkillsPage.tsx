import { useEffect, useRef, useState } from "react";
import InstalledSkills from "./InstalledSkills";
import Switch from "./Switch";
import { useDialogFocus } from "../lib/dialogFocus";
import { invoke } from "@tauri-apps/api/core";
import { homeDir, join } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { action, cancelAction, field as input, SettingsBack, SettingsHeading } from "./SettingsRow";
import { Skill, newId, slugify, skillCommands } from "../lib/store";
import { confirmDialog } from "../lib/confirm";
import { Found, SkillCheck, fromFile, offered, parseSkillFile, skillFolder, sourceOf, tooBig } from "../lib/skillFile";
import { useEscapeHold } from "../lib/escape";
import { confirmDiscard, focusItem, heldForm, useHeldForm, useReturnFocus } from "../lib/settingsForm";

interface Props {
  active: boolean;
  skills: Skill[];
  onChange: (s: Skill[]) => void;
  onBack: () => void;
  onPlugins?: () => void;
  off: string[];
  onOff: (names: string[]) => void;
  embedded?: boolean;
  checks?: SkillCheck[];
  onCheck?: () => void;
}

export default function SkillsPage({ active, skills, onChange, onBack, onPlugins, off, onOff, embedded, checks = [], onCheck }: Props) {
  const [kept] = useState(() => heldForm<{ editing: string; now: Found; start: Found }>("skill"));
  const [editing, setEditing] = useState<string | null | "new">(kept?.editing ?? null);
  useEscapeHold(active && editing !== null, () => void leave());
  const [name, setName] = useState(kept?.now.name ?? "");
  const [description, setDescription] = useState(kept?.now.description ?? "");
  const [instructions, setInstructions] = useState(kept?.now.instructions ?? "");
  const [start, setStart] = useState<Found>(kept?.start ?? { name, description, instructions });
  const dirty = editing !== null && (name !== start.name || description !== start.description || instructions !== start.instructions);
  useReturnFocus(editing);
  useHeldForm("skill", dirty && { editing, now: { name, description, instructions }, start });
  const [found, setFound] = useState<Found[] | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box, active && !!found, () => setFound(null));
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);

  const [scanning, setScanning] = useState(false);
  const [fromPlugins, setFromPlugins] = useState(0);
  const check = useRef(onCheck);
  check.current = onCheck;
  useEffect(() => { if (active) check.current?.(); }, [active]);
  useEffect(() => {
    if (!active) return;
    void invoke<{ skills: string[] }[]>("plugin_list").then((list) => setFromPlugins(list.reduce((n, p) => n + p.skills.length, 0))).catch(() => {});
  }, [active]);
  if (!active) return null;

  const has = (n: string) => skills.some((s) => slugify(s.name) === slugify(n));
  const add = (list: Found[]) => {
    const names = new Set(skills.map((s) => slugify(s.name)));
    const fresh = list.filter((f) => {
      const key = slugify(f.name);
      if (!key || !f.instructions || names.has(key)) return false;
      names.add(key);
      return true;
    });
    if (fresh.length) onChange([...skills, ...fresh.map((f) => ({ id: newId(), ...f }))]);
    return fresh.length;
  };

  const scanClaudeCode = async () => {
    setNote(null);
    setScanning(true);
    try {
      const dir = await join(await homeDir(), ".claude", "skills");
      const entries = await invoke<string[]>("list_dir", { path: dir });
      const out: Found[] = [];
      const big: string[] = [];
      for (const e of entries.filter((x) => x.endsWith("/")).sort()) {
        const folder = e.slice(0, -1);
        try {
          const raw = await invoke<string>("read_file", { path: await join(dir, folder, "SKILL.md") });
          if (tooBig(raw)) {
            big.push(folder);
            continue;
          }
          const file = await join(dir, folder, "SKILL.md");
          const skill = fromFile(parseSkillFile(raw, folder), file);
          const source = sourceOf(skill, file);
          const taken = out.some((f) => slugify(f.name) === slugify(skill.name));
          out.push({ ...skill, source, name: taken ? `${skill.name} (${folder})` : skill.name });
        } catch {}
      }
      setFound(out);
      if (big.length) setNote(`Too large to import (over 100 KB): ${big.join(", ")}.`);
      setPicked(out.filter((f) => !has(f.name)).map((f) => f.name));
    } catch {
      setNote("No Claude Code skills folder was found on this computer.");
    }
  };

  const importFile = async () => {
    setNote(null);
    const path = await open({ title: "Choose a SKILL.md file", filters: [{ name: "Skill", extensions: ["md", "txt"] }] });
    if (typeof path !== "string") return;
    try {
      const raw = await invoke<string>("read_file", { path });
      if (tooBig(raw)) return setNote("That file is over 100 KB, which is too large for a skill. Shorten it, then import it again.");
      const parts = path.split(/[\\/]/);
      const base = parts[parts.length - 1].replace(/\.[^.]+$/, "");
      const named = /^skill$/i.test(base);
      const parsed = parseSkillFile(raw, named ? parts[parts.length - 2] ?? base : base);
      const skill = { ...fromFile(parsed, path), source: sourceOf(fromFile(parsed, path), path) };
      if (!skill.instructions) return setNote("That file is empty.");
      if (has(skill.name)) return setNote(`A skill named "${skill.name}" already exists.`);
      add([skill]);
      setNote(`Imported "${skill.name}".`);
    } catch (e) {
      setNote(`Could not read that file: ${String(e).replace(/^\w*Error:\s*/, "")}`);
    }
  };

  const openForm = (id: string, s: Found) => {
    setEditing(id);
    setName(s.name);
    setDescription(s.description);
    setInstructions(s.instructions);
    setStart({ name: s.name, description: s.description, instructions: s.instructions });
  };
  const openNew = () => openForm("new", { name: "", description: "", instructions: "" });
  const openEdit = (s: Skill) => openForm(s.id, s);
  const leave = async () => {
    if (!dirty || await confirmDiscard("skill")) setEditing(null);
  };

  const commands = skillCommands(skills);
  const duplicate = skills.some((s) => s.id !== editing && slugify(s.name) === slugify(name));
  const preview = editing === "new" ? skillCommands([...skills, { name }])[skills.length]
    : skillCommands(skills.map((s) => s.id === editing ? { name } : s))[skills.findIndex((s) => s.id === editing)];
  const save = () => {
    if (duplicate || !name.trim() || !instructions.trim()) return;
    const id = editing && editing !== "new" ? editing : newId();
    const skill: Skill = { ...skills.find((s) => s.id === id), id, name: name.trim(), description: description.trim(), instructions: instructions.trim() };
    const dir = skillFolder(start as Skill);
    if (dir && !skill.source) {
      const same = checks.some((x) => x.skill.id === id && x.kind === "same");
      skill.source = { ...sourceOf(start, `${dir}${dir.includes("\\") ? "\\" : "/"}SKILL.md`), ...(same ? {} : { text: "" }) };
    }
    onChange(skills.some((s) => s.id === id) ? skills.map((s) => (s.id === id ? skill : s)) : [...skills, skill]);
    setEditing(null);
  };

  const remove = async (s: Skill) => {
    if (await confirmDialog(`Delete skill "${s.name}"?`)) {
      onChange(skills.filter((x) => x.id !== s.id));
      focusItem(skills[skills.indexOf(s) + 1]?.id);
    }
  };

  const update = (list: Skill[]) => {
    onChange(skills.map((s) => {
      const next = list.find((x) => x.id === s.id);
      return next ? { ...s, description: next.description, instructions: next.instructions, source: next.source } : s;
    }));
    setNote(`Updated ${list.length} ${list.length === 1 ? "skill" : "skills"}.`);
    focusItem(list[0]?.id);
  };
  const ready = checks.filter(offered);
  const unsure = ready.some((x) => x.kind === "differs");
  const ask = async (list: SkillCheck[], text: string) => {
    if (list.every((x) => x.kind === "newer") || await confirmDialog(text, { confirmLabel: "Update" })) update(list.map((x) => x.skill));
  };
  const changed = (s: Skill) => checks.find((x) => x.skill.id === s.id && x.kind !== "same");

  const form = editing !== null;

  const body = !form ? (
    <>
      <div className="mb-2 flex items-center gap-2">
        <SettingsHeading>Skills</SettingsHeading>
        <button data-new-item onClick={openNew} className={action}>
          New skill
        </button>
      </div>
      <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
        Reusable instruction sets. Alter sees each skill's name and description and loads the full instructions when a request matches, or when you type its name after a slash.
      </p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-[var(--bd-soft)] py-4">
        <div className="min-w-0 flex-[1_1_13rem]">
          <p className="text-sm text-[var(--txt)]">Import skills</p>
          <p className="mt-0.5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
            Copy the skills Claude Code has on this computer, or pick a SKILL.md file.
          </p>
          {note && <p role="status" className={`mt-1 text-xs ${/^(Imported|Updated)/.test(note) ? "text-[var(--txt-dim)]" : "text-[var(--danger)]"}`}>{note}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => void scanClaudeCode().finally(() => setScanning(false))} disabled={scanning} className={`${action} disabled:opacity-60`}>
            {scanning ? "Looking…" : "From Claude Code"}
          </button>
          <button onClick={() => void importFile()} className={action}>
            From a file
          </button>
        </div>
      </div>
      {ready.length > 0 && (
        <div className="flex items-center gap-3 border-b border-[var(--bd-soft)] py-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm text-[var(--txt)]">{ready.length} {ready.length === 1 ? "skill differs" : "skills differ"} from the original</p>
            <p className="mt-0.5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">Update takes the newest text of {ready.map((x) => x.skill.name).join(", ")}.{unsure ? " If you changed one of them in Alter, that change is replaced." : ""}</p>
          </div>
          <button onClick={() => void ask(ready, `Replace ${ready.length === 1 ? "this copy" : `these ${ready.length} copies`} with the original? Changes you made to them in Alter are lost.`)} className={`${action} shrink-0 bg-[var(--panel-2)]`}>{ready.length === 1 ? "Update" : "Update all"}</button>
        </div>
      )}
      {fromPlugins > 0 && (
        <p className="border-b border-[var(--bd-soft)] py-3 text-[0.8125rem] text-[var(--txt-dim)]">
          {fromPlugins} {fromPlugins === 1 ? "skill comes" : "skills come"} from plugins. {onPlugins && <button onClick={onPlugins} className="text-[var(--txt)] underline">Open Plugins</button>}
        </p>
      )}
      {skills.length === 0 && !fromPlugins && <p className="py-8 text-center text-[0.8125rem] text-[var(--txt-dim)]">No skills yet.</p>}
      {skills.map((s, i) => (
        <div key={s.id} className="flex items-center gap-3 border-b border-[var(--bd-soft)] py-3 last:border-b-0">
          <button data-item={s.id} onClick={() => openEdit(s)} className="min-w-0 flex-1 text-left">
            <p className="truncate text-sm text-[var(--txt)]">{s.name}{commands[i] !== slugify(s.name) && <span className="ml-2 text-xs text-[var(--txt-dim)]">/{commands[i]}</span>}</p>
            {["edited", "match"].includes(changed(s)?.kind ?? "") && <p className="mt-0.5 text-xs text-[var(--txt-dim)]">{changed(s)!.kind === "edited" ? "The original changed, and you changed this copy. Update replaces your changes." : "Claude Code has a skill with this name and other text. Update replaces this copy with it."}</p>}
            {s.description && <p className="mt-0.5 line-clamp-2 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">{s.description}</p>}
          </button>
          {changed(s) && <button aria-label={`Update ${s.name}`} onClick={() => void ask([changed(s)!], `Replace "${s.name}" with the original? Changes you made to it in Alter are lost.`)} className="min-h-7 shrink-0 rounded-md px-2 py-0.5 text-[0.8125rem] text-[var(--txt)] hover:bg-[var(--panel-2)]">
            Update
          </button>}
          <button onClick={() => openEdit(s)} className="min-h-7 shrink-0 rounded-md px-2 py-0.5 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]">
            Edit
          </button>
          <button onClick={() => void remove(s)} className="min-h-7 shrink-0 rounded-md px-2 py-0.5 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]">
            Delete
          </button>
          <Switch on={!s.off} label={`Use ${s.name}`} title={s.off ? "Off. No chat uses this skill" : "On"} onChange={() => onChange(skills.map((x) => x.id === s.id ? { ...x, off: !x.off || undefined } : x))} />
        </div>
      ))}
      <InstalledSkills off={off} onOff={onOff} />
    </>
  ) : (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <SettingsBack label="Back to skills" onBack={() => void leave()} />
        <SettingsHeading>{editing === "new" ? "New skill" : "Edit skill"}</SettingsHeading>
      </div>
      <div>
        <label htmlFor="skill-name" className="text-[0.8125rem] text-[var(--txt-dim)]">Name</label>
        <input id="skill-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Commit messages" className={`${input} mt-1`} />
        {name.trim() && !duplicate && preview && <p role="status" className="mt-1 text-xs text-[var(--txt-dim)]">{slugify(name) && preview !== slugify(name) ? `/${slugify(name)} is already in use. ` : ""}Run this skill with /{preview}.</p>}
        {duplicate && <p role="alert" className="mt-1 text-xs text-[var(--danger)]">Another skill already uses /{slugify(name)}. Choose a different name.</p>}
      </div>
      <div>
        <label htmlFor="skill-description" className="text-[0.8125rem] text-[var(--txt-dim)]">
          Description <span className="text-[var(--txt-dim)]">(when to use it)</span>
        </label>
        <input id="skill-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="One line, used to decide when this skill applies" className={`${input} mt-1`} />
        {!description.trim() && instructions.trim() && <p className="mt-1 text-xs text-[var(--txt-dim)]">Add a description so Alter knows when to use this skill. You can always type its command.</p>}
      </div>
      <div>
        <label htmlFor="skill-instructions" className="text-[0.8125rem] text-[var(--txt-dim)]">Instructions</label>
        <textarea id="skill-instructions" value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Full instructions Alter should follow when this skill is used…" rows={14} className={`${input} mt-1 resize-none font-mono`} />
      </div>
      <div className="flex items-center justify-end gap-2">
        <button onClick={() => void leave()} className={cancelAction}>
          Cancel
        </button>
        <button onClick={save} disabled={duplicate || !name.trim() || !instructions.trim()} className={`${action} bg-[var(--panel-2)]`}>
          {editing === "new" ? "Add skill" : "Save changes"}
        </button>
      </div>
    </div>
  );

  const picker = found && (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60" onClick={() => setFound(null)}>
      <div ref={box} role="dialog" aria-modal="true" aria-label="Import from Claude Code" className="flex max-h-[80vh] w-[520px] max-w-[92vw] flex-col rounded-xl border border-[var(--bd)] bg-[var(--modal)] shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 pt-4">
          <h2 className="text-sm font-semibold text-[var(--txt)]">Import from Claude Code</h2>
          <p className="mt-0.5 text-[0.8125rem] text-[var(--txt-dim)]">
            {found.length ? "These are copies. Alter tells you when an original changes." : "Claude Code has no skills on this computer yet."}
          </p>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {found.map((f) => {
            const added = has(f.name);
            return (
              <label key={f.name} className={`flex items-start gap-3 border-b border-[var(--bd-soft)] py-2.5 last:border-b-0 ${added ? "opacity-50" : "cursor-pointer"}`}>
                <input
                  type="checkbox"
                  disabled={added}
                  checked={!added && picked.includes(f.name)}
                  onChange={() => setPicked((p) => (p.includes(f.name) ? p.filter((x) => x !== f.name) : [...p, f.name]))}
                  className="mt-1 accent-[var(--txt)]"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-[0.8125rem] text-[var(--txt)]">
                    {f.name}
                    {added && <span className="ml-2 text-xs text-[var(--txt-dim)]">already added</span>}
                  </span>
                  {f.description && <span className="mt-0.5 line-clamp-2 block text-xs leading-snug text-[var(--txt-dim)]">{f.description}</span>}
                </span>
              </label>
            );
          })}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--bd-soft)] px-5 py-3">
          <button onClick={() => setFound(null)} className={cancelAction}>
            Cancel
          </button>
          <button
            onClick={() => {
              const n = add(found.filter((f) => picked.includes(f.name)));
              setFound(null);
              setNote(`Imported ${n} ${n === 1 ? "skill" : "skills"} from Claude Code.`);
            }}
            disabled={!found.some((f) => picked.includes(f.name) && !has(f.name))}
            className={`${action} bg-[var(--panel-2)]`}
          >
            Import {found.filter((f) => picked.includes(f.name) && !has(f.name)).length || ""}
          </button>
        </div>
      </div>
    </div>
  );

  if (embedded)
    return (
      <>
        {body}
        {picker}
      </>
    );

  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-[var(--bg)]">
      <header className="flex min-h-12 items-center gap-3 border-b border-[var(--bd-soft)] px-5">
        <SettingsBack label="Back to workspace" onBack={onBack} />
      </header>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-10 py-6">{body}</div>
      </div>
      {picker}
    </div>
  );
}
