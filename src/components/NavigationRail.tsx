import { ReactNode } from "react";
import { shortcutLabel } from "../lib/shortcuts";
import { IconClock, IconCommand, IconSearch, IconSettings, IconSidebar } from "./Icons";
import UpdateButton from "./UpdateButton";

type Props = {
  active: string | null;
  hidden: boolean;
  waiting: number;
  toggle: () => void;
  create: () => void;
  switchChat: () => void;
  usage: () => void;
  commands: () => void;
  settings: (tab: "general" | "routines" | "skills") => void;
  skillUpdates?: number;
};

export default function NavigationRail({ active, hidden, waiting, toggle, create, switchChat, usage, commands, settings, skillUpdates }: Props) {
  const section = active === "routines" ? "Routines" : active ? "Settings" : null;
  const item = (label: string, icon: ReactNode, onClick: () => void, shortcut?: string, pressed?: boolean, note?: string) => (
    <button type="button" className={`rail-action ${label === "New chat" ? "rail-main" : ""}`} aria-label={note ? `${label}, ${note}` : label} aria-pressed={pressed} aria-current={label === section ? "page" : undefined} onClick={onClick}>
      {icon}
      {note && <span aria-hidden className="absolute right-1 top-1 h-2 w-2 rounded-full bg-[var(--txt)]" />}
      <span className="rail-hint" aria-hidden>{label}{note && <span className="text-[var(--txt-dim)]">{note}</span>}{shortcut && <kbd>{shortcut}</kbd>}</span>
    </button>
  );
  return (
    <nav className="navigation-rail" aria-label="Workspace">
      <div data-tauri-drag-region className="h-[var(--header-height)] w-full shrink-0" />
      {active ? item("Back to workspace", <svg viewBox="0 0 24 24"><path d="M20 12H4m7-7-7 7 7 7" /></svg>, toggle, shortcutLabel("sidebar"))
        : item(hidden ? "Show sidebar" : "Hide sidebar", <IconSidebar />, toggle, shortcutLabel("sidebar"), !hidden)}
      {item("New chat", <svg viewBox="0 0 24 24"><path d="M13 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-7M10 14l1-4 8-8 3 3-8 8-4 1Z" /></svg>, create, shortcutLabel("new"))}
      {item("Search chats", <IconSearch />, switchChat, shortcutLabel("search"), undefined, waiting ? `${waiting} ${waiting === 1 ? "needs" : "need"} input` : undefined)}
      <div className="my-1.5 w-6 border-t border-[var(--bd)]" />
      {item("Routines", <IconClock />, () => settings("routines"))}
      <div data-tauri-drag-region className="w-full flex-1" />
      <UpdateButton onSettings={() => settings("general")} />
      {item("Usage", <svg viewBox="0 0 24 24"><path d="M3.5 18a10 10 0 1 1 17 0H3.5ZM12 14l5-6" /><circle cx="12" cy="14" r="1" /></svg>, usage)}
      {item("Command palette", <IconCommand />, commands, shortcutLabel("commands"))}
      {item("Settings", <IconSettings />, () => settings(skillUpdates ? "skills" : "general"), undefined, undefined, skillUpdates ? `${skillUpdates} skill ${skillUpdates === 1 ? "update" : "updates"}` : undefined)}
    </nav>
  );
}
