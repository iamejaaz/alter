import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { checkRelease } from "../lib/release";

type Status = { phase?: string; text: string; version?: string };

const labels: Record<string, string> = { checking: "Checking…", building: "Building…", downloading: "Downloading…", installing: "Installing…", ready: "Update waiting" };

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
        if (!gone && found.ok && found.url) setRelease(found.text);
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
  const waiting = status.phase === "ready";
  return (
    <button
      type="button"
      disabled={["checking", "building", "downloading", "installing"].includes(status.phase ?? "")}
      title={release || status.text || `Alter ${status.version} is available`}
      onClick={() => release || waiting ? onSettings() : void invoke("update_now")}
      className="h-7 shrink-0 rounded-full border border-[var(--bd)] px-3 text-xs font-medium text-[var(--txt)] transition-colors hover:bg-[var(--panel-2)] disabled:text-[var(--txt-dim)]"
    >
      {labels[status.phase ?? ""] ?? "Update"}
    </button>
  );
}
