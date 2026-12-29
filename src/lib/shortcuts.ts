import { useSyncExternalStore } from "react";
import { IS_MAC } from "./store";

const tab = IS_MAC ? "ctrl+" : "mod+";

export const shortcutGroups = [
  { name: "Chats", items: [
    { id: "new", label: "New chat", keys: "mod+n" },
    { id: "search", label: "Search chats", keys: "mod+p" },
    { id: "next", label: "Next chat in the list", keys: `${tab}tab` },
    { id: "previous", label: "Previous chat in the list", keys: `${tab}shift+tab` },
    { id: "jump", label: "Open chat 1 to 9 in the list", keys: "mod+1" },
    { id: "archive", label: "Archive the open chat", keys: "" },
  ] },
  { name: "In a chat", items: [
    { id: "model", label: "Model and reasoning", keys: "mod+shift+m" },
    { id: "dictate", label: "Dictate", keys: "mod+shift+d" },
    { id: "aside", label: "Set the message aside, or bring it back", keys: "mod+s" },
    { id: "earlier", label: "Go to your previous message", keys: "alt+arrowup" },
    { id: "later", label: "Go to your next message", keys: "alt+arrowdown" },
    { id: "find", label: "Find in chat", keys: "mod+f" },
    { id: "file", label: "Find a file", keys: "mod+shift+p" },
    { id: "changes", label: "Show changes", keys: "" },
    { id: "terminal", label: "Open terminal", keys: `${tab}\`` },
    { id: "browser", label: "Open the Browser pane", keys: "" },
    { id: "allow", label: "Allow once", keys: "mod+shift+enter" },
    { id: "deny", label: "Deny", keys: "mod+shift+backspace" },
  ] },
  { name: "App", items: [
    { id: "commands", label: "Command palette", keys: "mod+k" },
    { id: "sidebar", label: "Show or hide the sidebar", keys: "mod+\\" },
    { id: "settings", label: "Open settings", keys: IS_MAC ? "mod+," : "" },
  ] },
] as const;

export type ShortcutId = (typeof shortcutGroups)[number]["items"][number]["id"];
const items: { id: ShortcutId; label: string; keys: string }[] = shortcutGroups.flatMap(g => [...g.items]);
const defaults = Object.fromEntries(items.map(s => [s.id, s.keys])) as Record<ShortcutId, string>;

const storageKey = "alter.shortcuts";
const load = (): Partial<Record<ShortcutId, string>> => {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    return Object.fromEntries(Object.entries(saved).filter(([id, keys]) => id in defaults && typeof keys === "string"));
  } catch { return {}; }
};
let changed = load();
let active = { ...defaults, ...changed };
const listeners = new Set<() => void>();

export const useShortcuts = () => useSyncExternalStore(listener => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}, () => active);

export function setShortcut(id: ShortcutId | "all", keys?: string) {
  const next = id === "all" ? {} : { ...changed };
  if (id !== "all") {
    if (keys === undefined || keys === defaults[id]) delete next[id];
    else next[id] = keys;
  }
  changed = next;
  active = { ...defaults, ...changed };
  try {
    if (Object.keys(changed).length) localStorage.setItem(storageKey, JSON.stringify(changed));
    else localStorage.removeItem(storageKey);
  } catch {}
  listeners.forEach(listener => listener());
}

export const isChanged = (id: ShortcutId) => id in changed;
export const anyChanged = () => Object.keys(changed).length > 0;

const punctuation: Record<string, string> = {
  Backslash: "\\", Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backquote: "`", Minus: "-", Equal: "=", Space: "space",
};

function keyOf(e: KeyboardEvent) {
  if (/^(Digit|Numpad)\d$/.test(e.code)) return e.code.slice(-1);
  if (e.key.length > 1 && e.key !== "Dead") return e.key.toLowerCase();
  const letter = e.code.match(/^Key([A-Z])$/)?.[1].toLowerCase();
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  if (letter) return letter;
  return (e.shiftKey || e.altKey || e.key === " " ? punctuation[e.code] : undefined) ?? e.key;
}

export function keysOf(e: KeyboardEvent) {
  if (["Meta", "Control", "Alt", "Shift", "AltGraph", "CapsLock", "Fn"].includes(e.key) || e.getModifierState?.("AltGraph") || (!IS_MAC && e.metaKey)) return "";
  return [(IS_MAC ? e.metaKey : e.ctrlKey) && "mod", IS_MAC && e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift", keyOf(e)].filter(Boolean).join("+");
}

export const isShortcut = (e: KeyboardEvent, id: ShortcutId) => !!active[id] && keysOf(e) === active[id];

export function shortcutOf(e: KeyboardEvent): { id: ShortcutId; digit?: number } | undefined {
  if (e.key === "\\" && (IS_MAC ? e.metaKey : e.ctrlKey) && active.sidebar === defaults.sidebar) return { id: "sidebar" };
  const keys = keysOf(e);
  if (!keys) return;
  const id = items.find(s => active[s.id] === keys)?.id;
  if (id && id !== "jump") return { id };
  if (active.jump && /[1-9]$/.test(keys) && keys.slice(0, -1) === active.jump.slice(0, -1)) return { id: "jump", digit: Number(keys.slice(-1)) };
}

const names: Record<string, string> = {
  arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→", escape: "Esc", space: "Space", pageup: "Page Up", pagedown: "Page Down",
  ...(IS_MAC ? { enter: "↩", backspace: "⌫", tab: "⇥", delete: "⌦" } : { enter: "Enter", backspace: "Backspace", tab: "Tab", delete: "Delete" }),
};

export function keysLabel(keys: string) {
  if (!keys) return "";
  const parts = keys.match(/^((?:mod\+|ctrl\+|alt\+|shift\+)*)(.+)$/)!;
  const has = (name: string) => parts[1].includes(name + "+");
  const key = names[parts[2]] ?? (parts[2].length === 1 || /^f\d+$/.test(parts[2]) ? parts[2].toUpperCase() : parts[2][0].toUpperCase() + parts[2].slice(1));
  return IS_MAC
    ? [has("ctrl") && "⌃", has("alt") && "⌥", has("shift") && "⇧", has("mod") && "⌘", key].filter(Boolean).join("")
    : [has("mod") && "Ctrl", has("alt") && "Alt", has("shift") && "Shift", key].filter(Boolean).join("+");
}

export const shortcutLabel = (id: ShortcutId) => id === "jump" && active.jump ? `${keysLabel(active.jump)} to ${keysLabel(active.jump.slice(0, -1) + "9")}` : keysLabel(active[id]);
export const shortcutHint = (id: ShortcutId) => shortcutLabel(id) || undefined;

const taken = new Set([
  ..."acvxzqwhm0=-".split("").map(k => `mod+${k}`), "mod++", "mod+shift+=", "mod+shift+-", "mod+shift+z", "mod+shift+c", "mod+shift+v", "mod+enter", "mod+shift+space", ...(IS_MAC ? ["mod+alt+h", "mod+tab", "mod+space", ..."abdefhknopty".split("").map(k => `ctrl+${k}`)] : ["mod+y", "alt+tab", "alt+f4", "alt+space"]),
]);

const editing = IS_MAC ? /^(mod|alt)\+(shift\+)?arrow(left|right)$|^mod\+(shift\+)?arrow(up|down)$|^(mod|alt)\+(backspace|delete)$|^alt\+enter$/
  : /^mod\+(shift\+)?(arrow(left|right)|home|end)$|^mod\+(backspace|delete)$|^alt\+(arrow(left|right)|enter)$/;

export function shortcutProblem(id: ShortcutId, keys: string) {
  const plain = !/^(mod|ctrl|alt)\+/.test(keys) && !/^(shift\+)?f\d+$/.test(keys);
  if (plain || /^alt\+(shift\+)?.$/.test(keys)) return `Add ${IS_MAC ? "⌘ or ⌃" : "Ctrl"} so that typing still works.`;
  if (taken.has(keys) || editing.test(keys) || /^(mod\+|ctrl\+|alt\+)+enter$/.test(keys)) return `${keysLabel(keys)} already has a fixed use.`;
  if (id === "jump" && !/[1-9]$/.test(keys)) return "Press the keys you want together with a number from 1 to 9.";
  const own = (other: ShortcutId) => other === "jump" ? active.jump && /[1-9]$/.test(keys) && keys.slice(0, -1) === active.jump.slice(0, -1)
    : id === "jump" ? /[1-9]$/.test(active[other]) && active[other].slice(0, -1) === keys.slice(0, -1) : active[other] === keys;
  const other = items.find(s => s.id !== id && own(s.id));
  return other ? `${keysLabel(keys)} is used by “${other.label}”. Change that one first.` : "";
}
