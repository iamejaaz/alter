import { useEffect, useRef, useState } from "react";

export interface PageQuestion {
  kind: string;
  message: string;
  text: string;
  url: string;
}

export default function PageDialog({ question, from, focus, onAnswer }: { question: PageQuestion; from: string; focus: boolean; onAnswer: (accept: boolean, text?: string) => void }) {
  const { kind, message } = question;
  const [text, setText] = useState(question.text);
  const first = useRef<HTMLElement | null>(null);
  const leaving = kind === "beforeunload";
  const answer = (accept: boolean) => onAnswer(accept, accept && kind === "prompt" ? text : undefined);
  useEffect(() => { if (focus) first.current?.focus({ preventScroll: true }); }, []);
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/60 p-4">
      <form
        role="alertdialog"
        aria-labelledby="page-dialog-from"
        aria-describedby="page-dialog-message"
        className="w-[380px] max-w-full rounded-2xl border border-[var(--bd)] bg-[var(--modal)] p-5 shadow-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          answer(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.repeat) e.preventDefault();
          if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          answer(false);
        }}
      >
        <p id="page-dialog-from" className="truncate text-[0.8125rem] text-[var(--txt-dim)]">{leaving ? "Leave this page?" : from ? `${from} says` : "This page says"}</p>
        <p id="page-dialog-message" className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-[var(--txt)] [overflow-wrap:anywhere]">{leaving ? "Changes you made may not be saved." : message}</p>
        {kind === "prompt" && (
          <input ref={el => { first.current = el; }} aria-label="Your answer" value={text} onChange={(e) => setText(e.target.value)}
            className="mt-3 w-full rounded-lg border border-[var(--bd)] bg-[var(--input)] px-2.5 py-1.5 text-sm text-[var(--txt)] focus:border-[var(--txt-faint)] focus:outline-none" />
        )}
        <div className="mt-5 flex justify-end gap-2">
          {kind !== "alert" && (
            <button type="button" onClick={() => answer(false)} className="rounded-lg px-4 py-2 text-sm text-[var(--txt-dim)] hover:bg-[var(--panel)] hover:text-[var(--txt)]">
              {leaving ? "Stay" : "Cancel"}
            </button>
          )}
          <button type="submit" ref={kind === "prompt" ? undefined : el => { first.current = el; }} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500">
            {leaving ? "Leave" : "OK"}
          </button>
        </div>
      </form>
    </div>
  );
}
