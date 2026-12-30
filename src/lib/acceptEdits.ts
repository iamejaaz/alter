import { invoke } from "@tauri-apps/api/core";
import type { ToolAsk } from "./api";
import type { Mode } from "./store";
import { runsLater } from "./tools";

export const codexMode = (mode: Mode = "auto") => mode === "edits" ? "ask" : mode;

export const tighterMode = (started: Mode, now: Mode): Mode =>
  started === "auto" && now !== "auto" ? (now === "edits" ? "edits" : "ask")
  : started === "edits" && now !== "edits" && now !== "auto" ? "ask"
  : started;

const EDITS = ["Edit", "MultiEdit", "Write", "NotebookEdit"];

export async function withPlaces(ask: ToolAsk, folder?: string | null): Promise<ToolAsk> {
  const { tool, input } = ask;
  if (!EDITS.includes(tool)) return ask;
  const paths = (Array.isArray(input.changes) ? (input.changes as { path?: string; kind?: string; to?: string }[]).filter(c => c.kind !== "delete").map(c => c.to || c.path)
    : [input.file_path, input.notebook_path]).filter((p): p is string => typeof p === "string" && !!p);
  const found = paths.length ? await invoke<(string | null)[]>("link_places", { folder, paths }).catch(() => null) : null;
  const places = paths.flatMap((path, i) => found?.[i] ? [[path, found[i]]] : []);
  return places.length ? { ...ask, places: Object.fromEntries(places) } : ask;
}

export async function editsInside(ask: Pick<ToolAsk, "tool" | "input" | "grantRoot" | "engine">, folder: string | null | undefined): Promise<boolean> {
  const { tool, input, grantRoot, engine } = ask;
  if (!folder || grantRoot || !EDITS.includes(tool)) return false;
  const changes = engine === "codex" && Array.isArray(input.changes) ? input.changes as { path?: string; kind?: string; to?: string }[] : undefined;
  if (changes?.some(c => c.kind === "delete")) return false;
  const paths = changes ? changes.flatMap(c => c.to ? [c.path, c.to] : [c.path]) : [input.file_path, input.notebook_path].filter(p => p !== undefined);
  if (!paths.length || !paths.every((p): p is string => typeof p === "string" && !!p && p === p.trim())) return false;
  const targets = await invoke<string[] | null>("edit_targets", { folder, paths }).catch(() => null);
  return targets?.length === paths.length && ![...paths, ...targets].some(runsLater);
}
