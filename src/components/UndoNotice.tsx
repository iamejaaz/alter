import { useCallback, useEffect, useRef, useState } from "react";
import { IS_MAC } from "../lib/store";
import { IconClose } from "./Icons";

export interface Notice {
  text: string;
  undo?: () => void;
  wait?: boolean;
  late?: boolean;
}

export function useUndo() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const typed = useRef(false);
  const show = useCallback((next: Notice) => {
    typed.current = !!next.late;
    setNotice(next);
  }, []);
  const clear = useCallback(() => setNotice(null), []);
  useEffect(() => {
    if (!notice || notice.wait) return;
    const timer = setTimeout(() => setNotice(null), 8000);
    const onInput = () => { typed.current = true; };
    const onKey = (e: KeyboardEvent) => {
      if (!notice.undo || e.isComposing || e.shiftKey || e.altKey || !(IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey) || e.key.toLowerCase() !== "z") return;
      const inField = e.target instanceof HTMLElement && e.target.matches("input, textarea, [contenteditable], .xterm *");
      const inPage = e.target instanceof HTMLElement && e.target.matches('[aria-label="Interactive browser page"]');
      if (inPage || (inField && typed.current) || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      setNotice(null);
      notice.undo();
    };
    window.addEventListener("input", onInput, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("input", onInput, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [notice]);
  return { notice, show, clear };
}

export default function UndoNotice({ notice, onClose, floating, low }: { notice: Notice | null; onClose: () => void; floating?: boolean; low?: boolean }) {
  return (
    <div role="status" className={!notice ? "sr-only" : floating
      ? `absolute left-1/2 ${low ? "top-[calc(var(--header-height)+3.5rem)]" : "top-[calc(var(--header-height)+0.5rem)]"} z-30 max-w-[calc(100%-2rem)] -translate-x-1/2 shadow-lg`
      : "mb-2 ml-2 shrink-0"}>
      {notice && (
        <div className="flex min-h-9 items-center gap-1 rounded-lg border border-[var(--bd)] bg-[var(--modal)] py-1 pl-2.5 pr-1 text-[0.8125rem] text-[var(--txt)]">
          <span title={notice.text} className="line-clamp-3 min-w-0 flex-1 [overflow-wrap:anywhere]">{notice.text}</span>
          {notice.undo && (
            <button type="button" title={IS_MAC ? "⌘Z" : "Ctrl+Z"} onClick={() => { onClose(); notice.undo!(); }}
              className="shrink-0 rounded-md px-1.5 py-1 font-medium hover:bg-[var(--panel-2)]">Undo</button>
          )}
          {!notice.wait && (
            <button type="button" aria-label="Close message" onClick={onClose}
              className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"><IconClose /></button>
          )}
        </div>
      )}
    </div>
  );
}
