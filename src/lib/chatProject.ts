import type { Conversation, Project } from "./store";

export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? "";

export function projectLabel(project: Project, projects: Project[]) {
  const twins = projects.filter(p => p.name.trim().toLowerCase() === project.name.trim().toLowerCase());
  if (twins.length < 2) return project.name;
  const base = (folder?: string) => (folder && baseName(folder)) || undefined;
  const sameFolder = twins.filter(p => p.folder === project.folder);
  const usePath = twins.some(p => p.id !== project.id && base(p.folder) === base(project.folder));
  const folder = (usePath ? project.folder : base(project.folder)) || "No folder";
  const index = sameFolder.length > 1 ? ` · ${sameFolder.findIndex(p => p.id === project.id) + 1}` : "";
  return `${project.name} (${folder}${index})`;
}

export function sidebarProject(c: Pick<Conversation, "projectId" | "folder">, projects: Project[]) {
  if (c.projectId === null) return undefined;
  return projects.find((p) => p.id === c.projectId) ?? (c.folder ? projects.find((p) => p.folder === c.folder) : undefined);
}

export function sidebarShowsFolder(chat: Conversation | null, projects: Project[], filterId: string | null, folder: string | null) {
  if (!folder) return false;
  if (filterId) return projects.some((p) => p.id === filterId && p.folder === folder);
  if (!chat || chat.pinned || chat.routineId) return false;
  const project = sidebarProject(chat, projects);
  return !project || project.folder === folder;
}

export function chatContext(
  target: Pick<Conversation, "projectId" | "folder"> | undefined,
  draftProjectId: string | null,
  activeProjectId: string | null,
  folder: string | null
) {
  return target
    ? { projectId: target.projectId, folder: target.folder }
    : { projectId: draftProjectId ?? activeProjectId ?? undefined, folder: folder ?? undefined };
}
