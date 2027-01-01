import { invoke } from "@tauri-apps/api/core";
import { homeDir, join } from "@tauri-apps/api/path";
import { slugify, textHash, type Skill } from "./store";

export interface Found {
  name: string;
  description: string;
  instructions: string;
  source?: Skill["source"];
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

export const skillText = (skill: Found) => textHash(`${skill.description}\n${skill.instructions}`);

export const fromFile = (parsed: Found, file: string) => {
  const dir = file.match(/^(.+)[\\/]skill\.[^\\/]+$/i)?.[1];
  return dir ? withFolder(parsed, dir) : parsed;
};

export const sourceOf = (found: Found, file: string, name = found.name) => ({ file, name, text: skillText(found) });

export type SkillCheck = { skill: Skill; kind: "same" | "newer" | "differs" | "edited" | "match"; known: boolean };

export const offered = (check: SkillCheck) => check.kind === "newer" || check.kind === "differs";

export async function checkSkills(skills: Skill[]): Promise<SkillCheck[]> {
  const home = await homeDir();
  const found = await Promise.all(skills.map(async (skill): Promise<SkillCheck | undefined> => {
    try {
      const dir = skillFolder(skill);
      const file = skill.source?.file ?? await join(dir ?? await join(home, ".claude", "skills", slugify(skill.name)), "SKILL.md");
      const raw = await invoke<string>("read_file", { path: file });
      if (tooBig(raw)) return;
      const shared = /[\\/]\.claude[\\/]skills[\\/][^\\/]+[\\/]SKILL\.md$/.test(file);
      const parsed = parseSkillFile(raw, skill.source?.name ?? skill.name);
      if (!parsed.instructions || (!shared && slugify(parsed.name) !== slugify(skill.source?.name ?? skill.name))) return;
      const fresh = fromFile(parsed, file);
      const next = { ...skill, description: fresh.description, instructions: fresh.instructions, source: sourceOf(fresh, file, parsed.name) };
      const known = shared && !/^---\r?\n(?:(?!---)[^\n]*\n)*?disable-model-invocation:\s*true/.test(raw.replace(/^\uFEFF/, ""));
      const was = skill.source?.text;
      const text = skillText(skill);
      if (text === skillText(fresh) || (!dir && text === skillText(parsed))) return { skill: next, kind: "same", known };
      if (was === undefined) return { skill: next, kind: dir ? "differs" : "match", known };
      if (was === next.source.text) return;
      return { skill: next, kind: text === was ? "newer" : "edited", known };
    } catch {}
  }));
  return found.filter(check => !!check);
}
