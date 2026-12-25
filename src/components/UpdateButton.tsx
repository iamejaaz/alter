import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { checkRelease } from "../lib/release";

type Status = { phase?: string; text: string; version?: string };

const labels: Record<string, string> = { checking: "Checking…", building: "Building…", downloading: "Downloading…", installing: "Installing…", ready: "Update waiting", error: "Update failed", retry: "Retry update" };

export default function UpdateButton({ onSettings }: { onSettings: () => void }) {
  const [status, setStatus] = useState<Status>({ text: "" });
  const [release, setRelease] = useState("");
  useEffect(() => {
    let gone = false;
    let received = false;
    let stop: (() => void) | undefined;
    void listen<Status>("alter://update", event => {
      received = true;
      setStatus(event.payload);
    }).then(async unsubscribe => {
      if (gone) return unsubscribe();
      stop = unsubscribe;
      const current = await invoke<Status>("update_status");
      if (!gone && !received) setStatus(current);
    }).catch(() => {});
    let timer: number | undefined;
    void invoke<{ version: string; releases?: boolean; debPackage?: boolean }>("app_version_info").then(info => {
      if (gone || !info.releases) return;
      const check = () => void checkRelease(info.version, info.debPackage).then(found => {
        if (!gone && found.ok && found.url) setRelease(found.text.match(/\d+(\.\d+)+/)?.[0] ?? found.text);
      });
      check();
      timer = window.setInterval(check, 6 * 60 * 60 * 1000);
    }).catch(() => {});
    return () => {
      gone = true;
      stop?.();
      clearInterval(timer);
    };
  }, []);
  if (!status.version && !release) return null;
  const working = ["checking", "building", "downloading", "installing"].includes(status.phase ?? "");
  const label = labels[status.phase ?? ""] ?? "Update";
  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={working}
      onClick={() => {
        if (working) return;
        if (release || ["ready", "error"].includes(status.phase ?? "")) onSettings();
        else void invoke("update_now");
      }}
      className="rail-action rail-update"
    >
      <svg viewBox="0 0 24 24" className={working ? "animate-pulse" : undefined}><path d="M12 4v11m-5-5 5 5 5-5M5 20h14" /></svg>
      <span className="rail-hint" aria-hidden>{label}<span className="text-[var(--txt-dim)]">Alter {status.version || release}</span></span>
    </button>
  );
}
