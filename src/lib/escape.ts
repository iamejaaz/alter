import { useEffect } from "react";

export function useEscapeHold(active: boolean, onEscape?: () => void) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest('[role="dialog"][aria-modal="true"], [role="combobox"][aria-expanded="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!onEscape) (document.activeElement as HTMLElement | null)?.blur?.();
      else if (!e.isComposing) onEscape();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [active]);
}
