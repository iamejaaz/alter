import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { startColumnDrag } from "../lib/columnDrag";

export default function ResizablePane({ name, className, hidden, onKeyDown, children }: {
  name: string; className: string; hidden?: boolean; onKeyDown?: (event: KeyboardEvent) => void; children: ReactNode;
}) {
  const key = "alter.paneWidth." + name;
  const pane = useRef<HTMLElement>(null);
  const [preferred, setPreferred] = useState(() => Number(localStorage.getItem(key)) || 0);
  const [available, setAvailable] = useState(window.innerWidth);
  useLayoutEffect(() => {
    const panel = pane.current!;
    const main = panel.parentElement!.querySelector("main")!;
    const measure = () => setAvailable(Math.round(window.innerWidth - main.getBoundingClientRect().left));
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    const sidebar = panel.parentElement!.querySelector(".chat-list");
    if (sidebar) observer.observe(sidebar);
    observer.observe(panel.closest(".alter-shell") ?? panel);
    measure();
    return () => observer.disconnect();
  }, []);
  const min = Math.min(300, Math.floor(available * 0.45));
  const max = Math.max(min, available - 360);
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  const width = clamp(preferred || available * 0.5);
  const save = (value: number) => {
    setPreferred(value);
    if (value) localStorage.setItem(key, String(value));
    else localStorage.removeItem(key);
  };

  return (
    <aside ref={pane} onKeyDown={onKeyDown} className={`relative shrink-0 ${className}`} style={{ width, display: hidden ? "none" : undefined }}>
      <div
        role="separator" aria-orientation="vertical" aria-label={`Resize ${name}`}
        aria-valuenow={width} aria-valuemin={min} aria-valuemax={max} aria-valuetext={`${width} pixels`}
        tabIndex={0} title="Drag to resize. Double-click to reset."
        className="group absolute inset-y-0 -left-1.5 z-20 flex w-3 cursor-col-resize touch-none select-none items-center justify-center focus-visible:outline-none"
        onPointerDown={e => {
          const x0 = e.clientX;
          const w0 = width;
          startColumnDrag(e, x => setPreferred(clamp(w0 + x0 - x)), x => { if (x !== x0) save(clamp(w0 + x0 - x)); });
        }}
        onDoubleClick={() => save(0)}
        onKeyDown={e => {
          const delta = e.shiftKey ? 48 : 16;
          if (e.key === "ArrowLeft") save(clamp(width + delta));
          else if (e.key === "ArrowRight") save(clamp(width - delta));
          else if (e.key === "Home") save(min);
          else if (e.key === "End") save(max);
          else if (e.key === "Enter") save(0);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <span className="h-10 w-1 rounded-full bg-[var(--bd)] group-hover:bg-indigo-400 group-focus-visible:bg-indigo-400 group-active:bg-indigo-400" />
      </div>
      {children}
    </aside>
  );
}
