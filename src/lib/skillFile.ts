import { invoke } from "@tauri-apps/api/core";
import type { Skill } from "./store";

export interface Found {
  name: string;
  description: string;
  instructions: string;
}

export function parseSkillFile(raw: string, fallbackName: string): Found {
  raw = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  const meta = (key: string) => {
    const line = m?.[1].match(new RegExp(`^${key}:\\s*(.*(?:\\n[ \\t]+.*)*)`, "m"))?.[1] ?? "";
    return line
      .replace(/^[>|][-+]?\s*\n?/, "")
      .replace(/\n\s+/g, " ")
      .trim()
      .replace(/^(['"])([\s\S]*)\1$/, "$2");
  };
  return {
    name: meta("name") || fallbackName,
    description: meta("description"),
    instructions: (m ? raw.slice(m[0].length) : raw).trim(),
  };
}

export const withFolder = (skill: Found, dir: string): Found =>
  skill.instructions ? { ...skill, instructions: `This skill's folder: ${dir}\n\n${skill.instructions}` } : skill;

export const tooBig = (raw: string) => raw.length > 30_000 && raw.endsWith("\n[truncated]");

export const skillFolder = (skill: Skill) => skill.instructions.match(/^This skill's folder: (.+)\n/)?.[1];

export const isClaudeSkill = (skill: Skill) => !skill.own && /[\\/]\.claude[\\/]skills[\\/][^\\/]+$/.test(skillFolder(skill) ?? "");

export async function newerSkills(skills: Skill[]): Promise<Skill[]> {
  const found = await Promise.all(skills.map(async skill => {
    const dir = skillFolder(skill);
    if (!dir) return;
    try {
      const raw = await invoke<string>("read_file", { path: `${dir}${dir.includes("\\") ? "\\" : "/"}SKILL.md` });
      if (tooBig(raw)) return;
      const { description, instructions } = withFolder(parseSkillFile(raw, skill.name), dir);
      if (instructions && (instructions !== skill.instructions || description !== skill.description)) return { ...skill, description, instructions };
    } catch {}
  }));
  return found.filter(skill => !!skill);
}
