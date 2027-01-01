import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "./confirm";
import { keepAllLive } from "./liveText";
import { storage } from "./store";

export const confirmStop = () => confirmDialog("Stop all running chats, background tasks and terminal programs to update Alter now? Unfinished work may be lost. Cancel to keep waiting.", { confirmLabel: "Stop and update", destructive: true });

export async function forceUpdate() {
  keepAllLive();
  await storage.saveBeforeRestart();
  await invoke("force_update");
}
