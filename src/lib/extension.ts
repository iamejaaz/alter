import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export const extensionMissing = (text: string) => /^(?:Error: |<tool_use_error>)*The Alter extension is not connected/.test(text);

export function useExtensionLinked() {
  const [linked, setLinked] = useState(false);
  useEffect(() => {
    const check = () => void invoke<{ connected: boolean }>("tab_control_status").then(s => setLinked(s.connected)).catch(() => {});
    check();
    const timer = window.setInterval(check, 5000);
    return () => window.clearInterval(timer);
  }, []);
  return linked;
}
