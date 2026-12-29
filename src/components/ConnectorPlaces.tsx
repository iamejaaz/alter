import { Connector, Project } from "../lib/store";
import Row, { segment } from "./SettingsRow";
import Switch from "./Switch";

export default function ConnectorPlaces({ value, projects, onChange }: {
  value: Pick<Connector, "projectIds" | "codexOnly">;
  projects: Project[];
  onChange: (patch: Pick<Connector, "projectIds" | "codexOnly">) => void;
}) {
  const picked = value.projectIds;
  const none = projects.length > 0 && !projects.some((p) => picked?.includes(p.id));
  return (
    <>
      {(picked || projects.length > 0) && (
        <Row
          title="Projects"
          desc={picked ? <>Only chats in these projects can use it.{none && <span role="status" className="block text-[var(--danger)]">Choose at least one project.</span>}</> : "Use it in every chat, or only in chats of some projects."}
          control={
            <div className="grid grid-cols-2 gap-0.5 rounded-lg border border-[var(--bd)] p-0.5">
              <button type="button" aria-pressed={!picked} onClick={() => onChange({ projectIds: undefined })} className={segment(!picked)}>All chats</button>
              <button type="button" aria-pressed={!!picked} onClick={() => onChange({ projectIds: picked ?? [] })} className={segment(!!picked)}>Some projects</button>
            </div>
          }
        >
          {picked && (
            <div role="group" aria-label="Projects" className="max-h-52 overflow-y-auto">
              {projects.map((p) => (
                <label key={p.id} className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[0.8125rem] text-[var(--txt)]">
                  <input
                    type="checkbox"
                    checked={picked.includes(p.id)}
                    onChange={() => onChange({ projectIds: picked.includes(p.id) ? picked.filter((id) => id !== p.id) : [...picked, p.id] })}
                    className="accent-[var(--txt)]"
                  />
                  <span className="min-w-0 truncate">{p.name}</span>
                </label>
              ))}
              {!projects.length && <p className="text-[0.8125rem] text-[var(--txt-dim)]">There are no projects.</p>}
            </div>
          )}
        </Row>
      )}
      {value.codexOnly !== undefined && (
        <Row
          title="Codex only"
          desc="Claude Code chats already load their own copy of this server."
          control={<Switch title="Codex only" on={value.codexOnly} onChange={() => onChange({ codexOnly: !value.codexOnly })} />}
        />
      )}
    </>
  );
}
