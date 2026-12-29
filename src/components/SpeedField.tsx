import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import SelectField from "./SelectField";
import type { Profile } from "../lib/store";

export type CodexModel = { id: string; displayName?: string; isDefault?: boolean; serviceTiers?: { id: string; name: string; description?: string }[] };
type Tier = { value: string; label: string; description?: string };

type ClaudeModels = { models: string[]; fast: string[] };
const claudeModels = new Map<Profile, Promise<ClaudeModels>>();
export const readClaudeModels = (alterProfile: Profile) => {
  const known = claudeModels.get(alterProfile);
  if (known) return known;
  const read = invoke<ClaudeModels | null>("claude_models", { alterProfile }).then(found => found ?? { models: [], fast: [] });
  claudeModels.set(alterProfile, read);
  const retry = () => { window.setTimeout(() => claudeModels.delete(alterProfile), 600_000); };
  read.then(found => found.fast.length || retry(), retry);
  return read;
};

export const codexTiers = (catalog: CodexModel[], model?: string): Tier[] =>
  (catalog.find(m => !model || model === "codex" ? m.isDefault : m.id === model)?.serviceTiers ?? [])
    .map(tier => ({ value: tier.id, label: tier.name, description: tier.description }));

export default function SpeedField({ codex, alterProfile, model, catalog, value, onChange }: {
  codex: boolean; alterProfile: Profile; model?: string; catalog: CodexModel[]; value?: string; onChange: (speed: string) => void;
}) {
  const [fastModels, setFastModels] = useState<string[]>([]);
  useEffect(() => {
    if (codex) return;
    let current = true;
    void readClaudeModels(alterProfile).then(found => { if (current) setFastModels(found.fast); }, () => {});
    return () => { current = false; };
  }, [codex, alterProfile]);
  const tiers: Tier[] = codex ? codexTiers(catalog, model)
    : fastModels.includes(!model || model === "claude-code" ? "default" : model)
      ? [{ value: "fast", label: "Fast", description: "Quicker replies, paid from your usage credits" }] : [];
  if (value && !tiers.some(tier => tier.value === value)) tiers.push({ value, label: "Fast" });
  if (!tiers.length) return null;
  return (
    <div className="model-option"><span>Speed</span>
      <SelectField variant="composer" className="max-w-[220px]" title="Speed"
        value={value ?? ""} onChange={onChange}
        options={[{ value: "", label: "Default" }, ...tiers]}
      />
    </div>
  );
}
