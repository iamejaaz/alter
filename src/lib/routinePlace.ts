import { invoke } from "@tauri-apps/api/core";
import { baseName, projectLabel } from "./chatProject";
import { isClaudeCodeUrl, isCodexUrl, routineProblem, type Connection, type Conversation, type Project, type Routine } from "./store";

export type Place = Pick<Routine, "projectId" | "folder">;

export function routinePlace({ projectId, folder }: Place, projects: Project[]) {
  if (!projectId) return { folder, problem: "" };
  const project = projects.find(p => p.id === projectId);
  return project
    ? { projectId, folder: project.folder?.trim() || undefined, problem: "" }
    : { problem: "The project was removed. Open this routine and choose where it runs." };
}

export function placeLabel(place: Place, projects: Project[]) {
  const project = projects.find(p => p.id === place.projectId);
  return project ? projectLabel(project, projects) : place.folder ? baseName(place.folder) || place.folder : "";
}

export function placeOf(chat: Pick<Conversation, "projectId" | "folder" | "worktree">, projects: Project[]): Place {
  const folder = chat.worktree?.source ?? chat.folder;
  const project = projects.find(p => p.id === chat.projectId);
  return project && (!folder || project.folder === folder) ? { projectId: project.id } : { folder };
}

export async function checkPlace(place: Place, projects: Project[]) {
  const found = routinePlace(place, projects);
  if (!found.folder) return found;
  try {
    await invoke("folder_opens", { path: found.folder });
    return found;
  } catch {
    return { ...found, problem: `The folder ${found.folder} could not be opened. Open this routine and choose where it runs.` };
  }
}

export function routineChat(routine: Routine, place: Place, chats: Conversation[], connections: Connection[]) {
  const chat = routine.keepChat ? chats.find(c => c.id === routine.chatId) : undefined;
  return chat && !chat.peer && !chat.bridge && !routineProblem(connections, chat.connectionId) &&
    chat.folder === place.folder && (chat.projectId ?? undefined) === place.projectId ? chat : undefined;
}

export function scheduleReader(connections: Connection[], id?: string) {
  const own = connections.find(c => c.id === id);
  if (!own || !isCodexUrl(own.baseUrl)) return own;
  const able = connections.filter(c => !isCodexUrl(c.baseUrl) && !routineProblem(connections, c.id));
  return able.find(c => isClaudeCodeUrl(c.baseUrl) && !c.apiKey) ?? able[0];
}
