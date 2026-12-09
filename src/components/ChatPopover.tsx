import { ReactNode, useEffect, useRef, useState } from "react";

interface Props {
  label: string;
  trigger: ReactNode;
  position: "left" | "right" | "below";
  children: (close: () => void) => ReactNode;
}

export default function ChatPopover({ label, trigger, position, children }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("button:not(:disabled),select:not(:disabled)")?.focus();
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  return (
    <div ref={root} className={position === "below" ? "relative min-w-0" : position === "left" ? "shrink-0" : "min-w-0"} onKeyDown={(event) => {
      if (event.key !== "Escape" || !open) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
      <button ref={button} type="button" aria-expanded={open} aria-label={label} title={label}
        className="relative flex h-8 max-w-full items-center justify-center gap-1 rounded-lg px-1 text-[var(--txt-dim)] transition-colors hover:bg-[var(--panel-2)] hover:text-[var(--txt)] aria-expanded:bg-[var(--panel-2)]"
        onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {open && (
        <div role="group" aria-label={label} ref={panel}
          className={`absolute z-40 max-h-[55vh] overflow-y-auto rounded-2xl border border-[var(--bd)] bg-[var(--modal)] p-1.5 text-[0.9375rem] text-[var(--txt)] shadow-xl ${position === "below" ? "top-full left-0 mt-1 w-60" : position === "left" ? "bottom-full left-0 mb-2 w-80 max-w-full" : "bottom-full right-0 mb-2 w-80 max-w-full"}`}>
          {children(close)}
        </div>
      )}
    </div>
  );
}
