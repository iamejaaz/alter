import SelectField from "./SelectField";
import type { RepoGroup } from "../lib/repoGroups";
import { fileCount, when, type Turn } from "./Checkpoints";

export type Source = { kind: "branch" } | { kind: "turn"; chat: string; id: string };

const BRANCH = "branch";
const SELF = ".";

export function SourceField({ chat, turns, value, base, onChange }: {
  chat?: string; turns: Turn[]; value?: Source; base?: string | null; onChange: (source?: Source) => void;
}) {
  const picked = value?.kind === "turn" ? value.id : value ? BRANCH : "";
  const gone = picked && picked !== BRANCH && !turns.some(turn => turn.id === picked);
  return (
    <SelectField className="flex-1" variant="compact" title="Show changes from" value={picked}
      options={[
        { value: "", label: "Not committed", description: "Since the last commit" },
        { value: BRANCH, label: "Whole branch", description: base ? `Since ${base}` : "Since it left the main branch" },
        ...(gone ? [{ value: picked, label: "An earlier turn", disabled: true }] : []),
        ...(chat ? turns.slice(0, 20) : []).map(turn => ({
          value: turn.id, label: turn.restore ? "Files put back" : turn.title || "A turn", description: `Turn · ${when(turn.at)} · ${fileCount(turn.count)}`,
        })),
      ]}
      onChange={next => onChange(!next ? undefined : next === BRANCH ? { kind: "branch" } : { kind: "turn", chat: chat!, id: next })} />
  );
}

export function RepoField({ repos, value, onChange }: { repos: RepoGroup[]; value?: string; onChange: (repo?: string) => void }) {
  const total = repos.reduce((sum, repo) => sum + repo.count, 0);
  const rows = [...repos].sort((a, b) => Number(!a.count) - Number(!b.count));
  return (
    <SelectField className="flex-1" variant="compact" title="Repository" value={value === undefined ? "" : value || SELF}
      options={[
        { value: "", label: "All repositories", description: total ? fileCount(total) : "No changes" },
        ...rows.map(repo => ({ value: repo.name || SELF, label: repo.name || "This folder", description: repo.error || (repo.count ? fileCount(repo.count) : "No changes") })),
      ]}
      onChange={next => onChange(!next ? undefined : next === SELF ? "" : next)} />
  );
}
