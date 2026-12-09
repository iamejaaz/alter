import { useEffect, useState } from "react";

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
      {state === "failed" && <p role="alert" className="absolute right-0 z-30 mt-1 w-44 rounded-lg border border-[var(--bd)] bg-[var(--modal)] p-2 text-left text-[0.8125rem] text-red-500 shadow-lg">Copy failed. Select the text to copy it.</p>}
    </div>
  );
}
