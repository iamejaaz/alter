import { RefObject, useEffect, useRef } from "react";
import { composing } from "./escape";
import { shortcutOf } from "./shortcuts";

const opened: object[] = [];

export function useDialogFocus(box: RefObject<HTMLElement>, open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const self = {};
    opened.push(self);
    const previous = document.activeElement;
    const fields = () => [...(box.current?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, input:not(:disabled), [tabindex="0"]') ?? [])];
    (box.current?.querySelector<HTMLElement>("textarea, input:not(:disabled)") ?? box.current?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (opened[opened.length - 1] !== self || composing(e)) return;
      if (shortcutOf(e) || ((e.metaKey || e.ctrlKey) && ["n", "k", "p"].includes(e.key.toLowerCase()))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (e.key === "Tab") {
        const items = fields();
        if (!items.length) return;
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next = at < 0 ? 0 : (at + (e.shiftKey ? -1 : 1) + items.length) % items.length;
        e.preventDefault();
        items[next].focus();
        return;
      }
      if (e.key !== "Escape" || (e.target instanceof HTMLElement && e.target.getAttribute("role") === "combobox" && e.target.ariaExpanded === "true")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      opened.splice(opened.indexOf(self), 1);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);
}
