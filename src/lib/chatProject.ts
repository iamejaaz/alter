import type { Conversation, Project } from "./store";

export function sidebarProject(c: Conversation, projects: Project[]) {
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
