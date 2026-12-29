import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useDialogFocus } from "../lib/dialogFocus";
import { action, cancelAction } from "./SettingsRow";

interface Request { id: string; code: string; browser: string | null; seconds: number }

export default function PairPrompt() {
  const box = useRef<HTMLDivElement>(null);
  const [request, setRequest] = useState<Request | null>(null);
  const answer = (allow: boolean) => {
    if (request) void invoke("extension_pair_answer", { id: request.id, allow }).catch(() => {});
    setRequest(null);
  };
  useDialogFocus(box, !!request, () => answer(false));
  useEffect(() => {
    const look = () => void invoke<Request | null>("extension_pair_pending").then(setRequest, () => {});
    const stop = listen("alter://extension-pair", look);
    look();
    return () => void stop.then(off => off());
  }, []);
  useEffect(() => {
    if (!request) return;
    const timer = window.setTimeout(() => setRequest(null), request.seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [request]);
  if (!request) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60">
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="pair-title" aria-describedby="pair-text"
        className="w-[400px] max-w-[92vw] rounded-2xl border border-[var(--bd)] bg-[var(--modal)] p-5 shadow-2xl animate-fade-up">
        <h2 id="pair-title" className="text-sm font-semibold text-[var(--txt)]">Connect {request.browser ?? "your browser"} to Alter?</h2>
        <div id="pair-text">
          <p className="mt-1 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">A page named Alter opened in {request.browser ?? "your browser"}. Move this window aside to see it. If it shows this same code, click Allow here, then Connect on that page.</p>
          <p className="my-4 rounded-lg bg-[var(--panel)] py-3 text-center font-mono text-2xl tracking-wider text-[var(--txt)]">{request.code}</p>
          <p className="text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
            Chats can then use the sites you allow in that browser, signed in as you. If the code is different, or you did not start this, don’t allow it.
          </p>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={cancelAction} onClick={() => answer(false)}>Don’t allow</button>
          <button type="button" className={action} onClick={() => answer(true)}>Allow</button>
        </div>
      </div>
    </div>
  );
}
