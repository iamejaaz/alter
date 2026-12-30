import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "./confirm";

export interface WorktreeState {
  path: string;
  branch: string;
  keeps_branch: boolean;
  changes: number;
  commits: number;
  ignored: string[];
  problem: string | null;
}

const heavy = /(^|\/)(node_modules|venv|\.venv|__pycache__|\.cache|\.DS_Store)(\/|$)|\.pyc$/;
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export const changedText = (n: number) => `${count(n, "file")} not committed`;
export const commitsText = (n: number) => `${count(n, "commit")} only here`;
export const inFolder = (folder: string | undefined, path: string) => !!folder && (folder === path || (folder.startsWith(path) && /[\\/]/.test(folder[path.length])));

export function ignoredNames(states: WorktreeState[]) {
  const own = [...new Set(states.flatMap(state => state.ignored))].filter(name => !heavy.test(name));
  return own.slice(0, 6).join(", ") + (own.length > 6 ? ` and ${own.length - 6} more` : "");
}

export function lossText(states: WorktreeState[]) {
  const kept = states.filter(state => state.keeps_branch).map(state => state.branch);
  const own = ignoredNames(states);
  return [
    kept.length ? `${kept.length === 1 ? "The branch" : "The branches"} ${kept.join(", ")} and all commits stay in the repository.` : "Its commits are also on another branch or on the remote, so the branch goes too.",
    own ? `These files that Git ignores are deleted: ${own}.` : states.some(state => state.ignored.length) ? "Ignored folders such as node_modules are deleted too." : "",
  ].filter(Boolean).join(" ");
}

export async function removeWorktree(path: string) {
  const { branch } = await invoke<{ branch: string | null }>("worktree_remove", { path });
  return branch ? `Worktree removed. The branch ${branch} is still in the repository.` : "Worktree and branch removed.";
}

export async function offerWorktreeRemoval(folder: string, deleted: boolean, free: (path: string) => boolean, before: () => void) {
  const state = await invoke<WorktreeState | null>("worktree_state", { path: folder }).catch(() => null);
  if (!state || !free(state.path)) return;
  if (state.changes || state.problem) {
    return deleted ? `The worktree of this chat was kept. ${state.changes ? `It has ${changedText(state.changes)}.` : state.problem} You can find it in Settings, General, Worktrees.` : undefined;
  }
  if (!deleted && state.commits) return;
  const chat = deleted ? "" : " The chat stays in Archived, but it cannot work in this folder again.";
  if (!await confirmDialog(`Remove the worktree of this chat too?${chat}\n\n${lossText([state])}`, { confirmLabel: "Remove worktree", keepLabel: "Keep worktree", destructive: true })) return;
  if (!free(state.path)) return "The worktree was kept because another chat uses it.";
  before();
  try { return await removeWorktree(state.path); }
  catch (error) { return `The worktree was not removed. ${String(error)}`; }
}
