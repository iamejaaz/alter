import { useEffect, useRef, useState } from "react";

export const messageAction = "flex h-6 w-6 items-center justify-center rounded-md text-[var(--txt-faint)] opacity-0 transition-opacity hover:bg-[var(--panel-2)] hover:text-[var(--txt)] group-hover:opacity-100 focus-visible:opacity-100 disabled:invisible";

const paths = {
  idle: "M9 11a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2zM15 6V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h1",
  copied: "m5 12 4 4L19 6",
  failed: "m6 6 12 12M18 6 6 18",
};

export function setupCopyIcon(button: HTMLButtonElement, label: string, text: () => string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "h-3.5 w-3.5 fill-none stroke-current stroke-2");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  button.replaceChildren(svg);
  let timer: number;
  const show = (state: keyof typeof paths) => {
    path.setAttribute("d", paths[state]);
    button.title = state === "idle" ? label : state === "copied" ? "Copied" : "Copy failed";
    button.setAttribute("aria-label", button.title);
    button.classList.toggle("!opacity-100", state !== "idle");
    button.classList.toggle("!text-[var(--danger)]", state === "failed");
  };
  show("idle");
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text());
      show("copied");
    } catch {
      show("failed");
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(() => show("idle"), 1500);
  };
  return () => {
    window.clearTimeout(timer);
    button.onclick = null;
  };
}

export function CopyIconButton({ text, label = "Copy message", className = messageAction }: { text: string; label?: string; className?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const latest = useRef(text);
  latest.current = text;
  useEffect(() => {
    if (ref.current) return setupCopyIcon(ref.current, label, () => latest.current);
  }, [label]);
  return <button ref={ref} type="button" className={className} />;
}

export default function CopyButton({ text, label, className }: { text: string; label: string; className: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => setState("idle"), 1500);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <div className="relative shrink-0 text-right">
      <button
        className={className}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setState("copied");
          } catch {
            setState("failed");
          }
        }}
      >
        {state === "copied" ? "Copied" : label}
      </button>
      {state === "failed" && <p role="alert" className="absolute right-0 z-30 mt-1 w-44 rounded-lg border border-[var(--bd)] bg-[var(--modal)] p-2 text-left text-xs text-[var(--danger)] shadow-lg">Copy failed. Select the text to copy it.</p>}
    </div>
  );
}
