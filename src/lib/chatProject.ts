import type { Conversation, Project } from "./store";

export function sidebarProject(c: Conversation, projects: Project[]) {
  return projects.find((p) => p.id === c.projectId) ?? (c.folder ? projects.find((p) => p.folder === c.folder) : undefined);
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
