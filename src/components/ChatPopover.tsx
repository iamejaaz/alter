import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

interface Props {
  label: string;
  trigger: ReactNode;
  position: "left" | "right" | "below";
  children: (close: () => void) => ReactNode;
}

export default function ChatPopover({ label, trigger, position, children }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const keyboardOpen = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  useLayoutEffect(() => {
    const el = panel.current;
    const anchor = el?.offsetParent;
    if (!open || !el || !anchor || position === "below") return;
    const fit = () => {
      el.style.maxHeight = `min(70vh, ${anchor.getBoundingClientRect().top - 24}px)`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(anchor);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [open, position]);
  useEffect(() => {
    if (!open) return;
    if (!keyboardOpen.current) panel.current?.focus({ preventScroll: true });
    else panel.current?.querySelector<HTMLElement>("button:not(:disabled),select:not(:disabled)")?.focus();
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
        className={`relative flex h-8 ${position === "left" ? "w-8" : position === "right" ? "pl-2 pr-5" : "px-1"} max-w-full items-center justify-center gap-1 rounded-lg text-[var(--txt-dim)] transition-colors hover:bg-[var(--panel-2)] hover:text-[var(--txt)] aria-expanded:bg-[var(--panel-2)]`}
        onClick={(event) => { keyboardOpen.current = event.detail === 0; setOpen(!open); }}>
        {trigger}
      </button>
      {open && (
        <div role="group" aria-label={label} ref={panel} tabIndex={-1}
          className={`absolute z-40 outline-none max-h-[55vh] overflow-y-auto rounded-2xl border border-[var(--bd)] bg-[var(--modal)] p-1.5 text-sm text-[var(--txt)] shadow-xl ${position === "below" ? "top-full left-0 mt-1 w-60" : position === "left" ? "bottom-full left-0 mb-2 w-80 max-w-full" : "bottom-full right-0 mb-2 w-80 max-w-full"}`}>
          {children(close)}
        </div>
      )}
    </div>
  );
}
