import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useDialogFocus } from "../lib/dialogFocus";
import { cancelAction } from "./SettingsRow";

interface LinkDraft { text: string; source?: string | null; problem?: string | null }

export default function LinkDraftDialog({ mode, onUse, onOpen }: { mode: string; onUse: (text: string) => string | undefined; onOpen: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<LinkDraft | null>(null);
  const [error, setError] = useState("");
  const shown = useRef(false);
  const opened = useRef(onOpen);
  opened.current = onOpen;
  const close = () => {
    shown.current = false;
    setDraft(null);
  };
  useDialogFocus(box, !!draft, close);
  useEffect(() => {
    let live = true;
    let waiting: number | undefined;
    const take = (): unknown => {
      window.clearTimeout(waiting);
      if (!live) return;
      if ([...document.querySelectorAll('[aria-modal="true"], dialog[open]')].some(el => el !== box.current && !el.matches("[data-palette]")))
        return waiting = window.setTimeout(take, 400);
      return invoke<LinkDraft | null>("take_link_draft").then(next => {
      if (!next || shown.current) return;
      shown.current = true;
      opened.current();
      setError(next.problem ?? "");
      setDraft(next);
    }, () => {});
    };
    const stop = listen("alter://link-draft", take);
    void take();
    return () => {
      live = false;
      window.clearTimeout(waiting);
      void stop.then(off => off());
    };
  }, []);
  if (!draft) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={close}>
      <div ref={box} role="dialog" aria-modal="true" aria-label="Message from a link" onClick={event => event.stopPropagation()}
        className="flex max-h-[85vh] w-[520px] max-w-[92vw] flex-col rounded-2xl border border-[var(--bd)] bg-[var(--modal)] shadow-2xl animate-fade-up">
        <div className="flex min-h-0 flex-col gap-3 p-5">
          <div>
            <h2 className="text-sm font-semibold text-[var(--txt)]">Message from a link</h2>
            <p className="mt-1 text-[0.8125rem] leading-snug text-[var(--txt-dim)] [overflow-wrap:anywhere]">
              A link outside Alter wrote this text, not you.{draft.source ? ` It says it is from "${draft.source}", which Alter cannot check.` : ""} Read it before you use it.
            </p>
          </div>
          {draft.text && <div tabIndex={0} className="min-h-0 overflow-y-auto whitespace-pre-wrap rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-2 text-sm text-[var(--txt)] [overflow-wrap:anywhere]">{draft.text}</div>}
          {draft.text && <p className="text-[0.8125rem] text-[var(--txt-dim)]">It opens as a draft in a new chat with no folder, in {mode} mode. Nothing is sent until you send it.</p>}
          {error && <p role="alert" className="text-[0.8125rem] text-[var(--danger)]">{error}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--bd-soft)] px-5 py-3">
          <button type="button" onClick={close} className={cancelAction}>{draft.text ? "Cancel" : "Close"}</button>
          {draft.text && <button type="button" onClick={() => {
            const problem = onUse(draft.text);
            if (problem) setError(problem);
            else close();
          }} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500">Use as draft</button>}
        </div>
      </div>
    </div>
  );
}
