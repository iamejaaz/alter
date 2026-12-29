import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { composing } from "../lib/escape";

export interface PickedCode {
  view: "file" | "changes";
  source?: string;
  file: string;
  place: string;
  code: string;
  range: [number, number];
}

interface Draft { picked?: PickedCode; text: string }

const drafts = new Map<string, Draft>();

export function moveCommentDrafts(from: string, to?: string) {
  for (const [key, draft] of [...drafts]) {
    if (!key.startsWith(from + "\n")) continue;
    drafts.delete(key);
    if (to) drafts.set(to + key.slice(from.length), draft);
  }
}

export function useCommentDraft(chat: string, cwd: string) {
  const key = chat + "\n" + cwd;
  const [draft, setDraft] = useState<Draft>(() => drafts.get(key) ?? { text: "" });
  const [focus, setFocus] = useState(0);
  const change = (next: Draft) => {
    if (next.picked) drafts.set(key, next);
    else drafts.delete(key);
    setDraft(next);
  };
  return {
    draft, focus, change,
    pick: (picked: PickedCode, now: boolean, look = false) => {
      const move = !look || !draft.text.trim();
      if (move) change({ picked, text: draft.text });
      if (now) setFocus(n => n + 1);
      return move;
    },
  };
}

export default function CommentBar({ draft: { picked, text }, focus, change, onAdd }: Pick<ReturnType<typeof useCommentDraft>, "draft" | "focus" | "change"> & {
  onAdd: (picked: PickedCode, text: string) => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (focus) box.current?.focus(); }, [focus]);
  useLayoutEffect(() => {
    if (!box.current) return;
    box.current.style.height = "auto";
    box.current.style.height = `${Math.min(160, box.current.scrollHeight + 2)}px`;
  }, [text, picked]);
  if (!picked) return null;
  const add = () => {
    change({ text: "" });
    onAdd(picked, text.trim());
  };
  return (
    <form aria-label="Comment on code" className="shrink-0 border-t border-[var(--bd-soft)] bg-[var(--bg)] p-2" onSubmit={event => { event.preventDefault(); add(); }}>
      <textarea ref={box} rows={1} value={text} aria-label={`Comment on ${picked.place}`} placeholder="What should change here?"
        className="block w-full resize-none rounded-lg border border-[var(--bd)] bg-[var(--input)] px-2.5 py-1.5 text-sm text-[var(--txt)] focus:border-[var(--txt-faint)] focus:outline-none"
        onChange={event => change({ picked, text: event.target.value })}
        onKeyDown={event => {
          if (composing(event.nativeEvent)) return;
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            add();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (!text.trim()) change({ text: "" });
            else event.currentTarget.blur();
          }
        }} />
      <div className="mt-2 flex items-center gap-1.5">
        <span role="status" title={picked.place} className="min-w-0 flex-1 truncate pl-1 font-mono text-xs text-[var(--txt-dim)]">{picked.place.slice(picked.place.lastIndexOf("/") + 1)}</span>
        <button type="button" className="h-7 rounded-md px-2 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]" onClick={() => change({ text: "" })}>Cancel</button>
        <button className="h-7 rounded-md bg-[var(--txt)] px-2.5 text-[0.8125rem] font-medium text-[var(--bg)] hover:opacity-80">Add to message</button>
      </div>
    </form>
  );
}
