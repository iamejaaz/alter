import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirmStop, forceUpdate } from "../lib/forceUpdate";
import { checkRelease } from "../lib/release";
import ActionMenu from "./ActionMenu";

type Status = { phase?: string; text: string; version?: string; busy?: boolean; phone?: boolean };

const labels: Record<string, string> = { checking: "Checking…", building: "Building…", downloading: "Downloading…", installing: "Installing…", ready: "Updates when work finishes", error: "Update failed", retry: "Update failed" };

export default function UpdateButton({ onSettings }: { onSettings: () => void }) {
  const [status, setStatus] = useState<Status>({ text: "" });
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState(false);
  const [failed, setFailed] = useState("");
  const [release, setRelease] = useState("");
  const now = useRef<"" | "phone" | "all">("");
  const phase = status.phase ?? "";
  const stopFailed = (error: unknown) => setFailed(String(error).replace(/^Error: /, ""));
  const shown = !!status.version;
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
  useEffect(() => {
    if (!shown) return;
    const read = () => void invoke<Status>("update_status").then(current => { setBusy(!!current.busy); setPhone(!!current.phone); }).catch(() => {});
    read();
    const timer = window.setInterval(read, 3000);
    return () => clearInterval(timer);
  }, [shown]);
  useEffect(() => {
    if (["idle", "error", "retry"].includes(phase)) now.current = "";
    if (phase !== "ready" || !now.current) return;
    const agreed = now.current;
    now.current = "";
    void (async () => {
      const current = agreed === "phone" ? await invoke<Status>("update_status") : undefined;
      if (!current || current.phone || !current.busy) await forceUpdate();
    })().catch(stopFailed);
  }, [phase]);
  if (!status.version && !release) return null;
  const working = ["checking", "building", "downloading", "installing"].includes(phase);
  const label = failed ? "Update did not start" : phase === "ready" && phone ? "Updates when your phone disconnects" : labels[phase] ?? "Update available";
  const version = status.version || release;
  const inner = <>
    <svg viewBox="0 0 24 24" className={working ? "animate-pulse" : undefined}><path d="M12 4v11m-5-5 5 5 5-5M5 20h14" /></svg>
    <span className="rail-hint" aria-hidden>{label}<span className="text-[var(--txt-dim)]">Alter {version}</span></span>
  </>;
  if (working) return <button type="button" aria-label={label} aria-disabled className="rail-action rail-update">{inner}</button>;
  if (!status.version) return <button type="button" aria-label={label} onClick={onSettings} className="rail-action rail-update">{inner}</button>;
  const waiting = phase === "ready";
  const pick = async (value: string) => {
    if (value === "settings") return onSettings();
    setFailed("");
    const current = await invoke<Status>("update_status").catch(() => status);
    if (value === "now" && current.busy) {
      if (!current.phone && !await confirmStop()) return;
      if (waiting) return forceUpdate().catch(stopFailed);
      now.current = current.phone ? "phone" : "all";
    }
    await invoke("update_now");
  };
  return (
    <ActionMenu label={label} className="rail-action rail-update" onPick={value => void pick(value)}
      options={[
        { value: "now", label: busy ? "Update now" : "Update and restart", description: failed || (phone ? "Disconnects your phone" : busy ? "Stops the work that is running" : `Alter ${version}. Your chats stay`) },
        ...(busy || waiting ? [{ value: "later", label: phone ? waiting ? "Waiting for your phone to disconnect" : "Update when your phone disconnects" : waiting ? "Waiting for work to finish" : "Update when work finishes", description: waiting ? "Alter then restarts by itself" : "Alter restarts by itself", disabled: waiting }] : []),
        { value: "settings", label: "Update settings" },
      ]}>
      {inner}
    </ActionMenu>
  );
}
