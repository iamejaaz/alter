import { IS_MAC } from "./store";

export const sizes = [14, 16, 18, 20] as const;
const key = "alter.textSize";
const saved = Number(localStorage.getItem(key));
let size = sizes.find((value) => value === saved) ?? 16;
const listeners = new Set<() => void>();

export function subscribeSize(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const textSize = () => size;

export function setTextSize(value: number) {
  size = sizes.find((n) => n === value) ?? 16;
  document.documentElement.style.fontSize = size + "px";
  try { localStorage.setItem(key, String(size)); } catch {}
  listeners.forEach((listener) => listener());
}

export function sizeShortcut(e: KeyboardEvent) {
  if (!(IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey) || e.altKey || !["+", "=", "-", "0"].includes(e.key)) return false;
  e.preventDefault();
  setTextSize(e.key === "0" ? 16 : Math.min(20, Math.max(14, size + (e.key === "-" ? -2 : 2))));
  return true;
}
