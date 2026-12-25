import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { storage } from "./store";

export const notify = (title: string, body: string, chat?: string) =>
  invoke("notify", { title, body, chat, sound: !!storage.loadSettings().notificationSound }).catch(() => {});

export function onNotificationClick(open: (chat: string) => void) {
  let gone = false;
  const take = () => {
    if (!gone) void invoke<string | null>("notice_chat").then((chat) => { if (chat) open(chat); }).catch(() => {});
  };
  const listening = listen("alter://notice-clicked", take);
  void listening.then(take).catch(() => {});
  return () => {
    gone = true;
    void listening.then((stop) => stop()).catch(() => {});
  };
}
