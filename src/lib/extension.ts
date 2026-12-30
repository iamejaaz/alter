import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export const extensionMissing = (text: string) => /^(?:Error: |<tool_use_error>)*The Alter extension is not connected/.test(text);

type Stage = "" | "waiting" | "allowed" | "connected" | "refused" | "expired";
export interface ExtensionState { connected: boolean; browsers: string[]; twice?: string[]; setup: number; stage: Stage; code: string; asker: string | null }

export function useExtension() {
  const [state, setState] = useState<ExtensionState>({ connected: false, browsers: [], setup: 0, stage: "", code: "", asker: null });
  useEffect(() => {
    const check = () => void invoke<ExtensionState>("tab_control_status").then(now => setState(was => JSON.stringify(was) === JSON.stringify(now) ? was : now), () => {});
    check();
    const timer = window.setInterval(check, 3000);
    return () => window.clearInterval(timer);
  }, []);
  return state;
}

export function connectedText({ connected, browsers }: ExtensionState) {
  if (!connected) return "Extension not connected.";
  const names = browsers.filter(Boolean);
  return names.length ? `Extension connected in ${names.join(" and ")}.` : "Extension connected.";
}
