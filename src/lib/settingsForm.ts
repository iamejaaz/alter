import { useEffect, useRef } from "react";
import { confirmDialog } from "./confirm";

export const confirmDiscard = (what: string) =>
  confirmDialog(`Discard your changes to this ${what}?`, { confirmLabel: "Discard", destructive: true });

const held = new Map<string, unknown>();

export const heldForm = <T>(key: string) => held.get(key) as T | undefined;

export function useHeldForm(key: string, value: unknown) {
  useEffect(() => {
    if (value) held.set(key, value);
    else held.delete(key);
  });
}

export function focusItem(id?: string) {
  setTimeout(() => {
    const row = id && document.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`);
    (row || document.querySelector<HTMLElement>("[data-new-item]"))?.focus();
  });
}

export function useReturnFocus(open: string | null) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (open === null && last.current !== null) focusItem(last.current);
    last.current = open;
  }, [open]);
}
