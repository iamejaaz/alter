import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { IconChevronRight } from "./Icons";
import { field } from "./SettingsRow";
import Switch from "./Switch";

interface Installed { name: string; description: string; file: string }

export default function InstalledSkills({ off, onOff }: { off: string[]; onOff: (names: string[]) => void }) {
  const [skills, setSkills] = useState<Installed[]>([]);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  useEffect(() => {
    void invoke<Installed[]>("installed_skills").then((list) => setSkills(list ?? [])).catch(() => {});
  }, []);
  if (!skills.length) return null;
  const wanted = search.trim().toLowerCase();
  const shown = skills.filter((s) => !wanted || `${s.name} ${s.description}`.toLowerCase().includes(wanted));
  const count = skills.filter((s) => off.includes(s.name)).length;
  return (
    <section aria-label="Skills on this computer" className="mt-4">
      <h3>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-11 w-full items-center gap-1.5 text-left text-sm text-[var(--txt)]">
          Skills on this computer
          <span className="text-[0.8125rem] text-[var(--txt-dim)]">· {skills.length}{count > 0 && `, ${count} off`}</span>
          <span aria-hidden className={`text-[var(--txt-faint)] ${open ? "rotate-90" : ""}`}><IconChevronRight /></span>
        </button>
      </h3>
      {open && <>
        <p className="pb-3 text-[0.8125rem] text-[var(--txt-dim)]">
          Claude Code and Codex find these on their own. Turn one off to hide it from every chat in Alter. The file stays, and the tools outside Alter still use it. An open chat follows from its next message.
        </p>
        {skills.length > 8 && <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a skill" aria-label="Find a skill" className={`${field} mb-1`} />}
        {shown.map((s) => (
          <div key={s.name} className="flex items-center gap-3 border-b border-[var(--bd-soft)] py-3 last:border-b-0">
            <div className="min-w-0 flex-1" title={s.file}>
              <p className="truncate text-sm text-[var(--txt)]">{s.name}</p>
              {s.description && <p className="mt-0.5 line-clamp-2 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">{s.description}</p>}
            </div>
            <Switch on={!off.includes(s.name)} label={`Use ${s.name}`} onChange={() => onOff(off.includes(s.name) ? off.filter((n) => n !== s.name) : [...off, s.name])} />
          </div>
        ))}
        {!shown.length && <p className="py-4 text-center text-[0.8125rem] text-[var(--txt-dim)]">No skill matches.</p>}
      </>}
    </section>
  );
}
