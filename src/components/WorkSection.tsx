import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { IconChevronRight } from "./Icons";

export const WorkChat = createContext("");

export default function WorkSection({ label, count, action, divided, children }: {
  label: string;
  count: number;
  action?: ReactNode;
  divided?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const key = "alter.workSection." + JSON.stringify([useContext(WorkChat), label]);
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(key) !== "closed"; } catch { return true; }
  });
  const toggle = () => {
    setOpen(!open);
    try {
      if (open) localStorage.setItem(key, "closed");
      else localStorage.removeItem(key);
    } catch {}
  };
  return (
    <section aria-label={label}>
      <div className="flex items-center gap-1 text-[var(--txt-dim)]">
        <h3 className="min-w-0 flex-1">
          <button type="button" aria-expanded={open} aria-controls={id}
            className="flex min-h-11 w-full items-center gap-1.5 rounded-lg px-1.5 text-left hover:text-[var(--txt)]"
            onClick={toggle}>
            {label} <span className="tabular-nums text-[var(--txt-faint)]">· {count}</span>
            <span aria-hidden className={open ? "rotate-90" : ""}><IconChevronRight /></span>
          </button>
        </h3>
        {action}
      </div>
      <div id={id} hidden={!open} className={divided ? "divide-y divide-[var(--bd)] pb-2" : "pb-2"}>{children}</div>
    </section>
  );
}
