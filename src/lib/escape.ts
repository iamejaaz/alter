import { useEffect, useRef } from "react";

export const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

export function useEscapeHold(active: boolean, onEscape?: () => void) {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      if (e.target instanceof Element && e.target.closest('[role="dialog"][aria-modal="true"], [role="combobox"][aria-expanded="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!latest.current) (document.activeElement as HTMLElement | null)?.blur?.();
      else if (!composing(e)) latest.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [active]);
}
