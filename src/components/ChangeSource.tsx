import SelectField from "./SelectField";
import type { RepoGroup } from "../lib/repoGroups";
import { fileCount } from "./Checkpoints";

const SELF = ".";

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
