import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export function useNodeMissing(active = true) {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (!active) return;
    const check = () => void invoke<{ node?: boolean } | null>("agent_browser_status").then(s => setMissing(s?.node === false)).catch(() => {});
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [active]);
  return missing;
}

export function NeedsNode({ plain }: { plain?: boolean }) {
  return <span className="mt-1 block text-[var(--danger)]">Needs Node.js 18 or newer, which was not found on this computer. Install it from {plain ? "nodejs.org" : <a href="https://nodejs.org" className="underline underline-offset-2">nodejs.org</a>}.</span>;
}
