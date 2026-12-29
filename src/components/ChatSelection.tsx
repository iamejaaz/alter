import { useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { IS_MAC } from "../lib/store";
import { IconClose } from "./Icons";

export function useChatSelection(shown: string[], activeId: string | null, list: RefObject<HTMLElement>) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const from = useRef<string | null>(null);
  const ids = chosen.size ? shown.filter(id => chosen.has(id)) : [];
  const clear = () => {
    from.current = null;
    if (chosen.size) setChosen(new Set());
  };
  const toggle = (id: string) => {
    from.current = id;
    const next = new Set(ids);
    if (!next.delete(id)) next.add(id);
    setChosen(next);
  };
  const click = (e: MouseEvent<HTMLElement>, id: string) => {
    if (IS_MAC ? e.metaKey : e.ctrlKey) toggle(id);
    else if (e.shiftKey) {
      const start = shown.indexOf(from.current && shown.includes(from.current) ? from.current : activeId ?? id);
      const end = shown.indexOf(id);
      const [a, b] = start < 0 ? [end, end] : [Math.min(start, end), Math.max(start, end)];
      from.current = shown[start < 0 ? end : start];
      setChosen(new Set([...ids, ...shown.slice(a, b + 1)]));
    } else {
      clear();
      return false;
    }
    e.currentTarget.focus({ preventScroll: true });
    return true;
  };
  const any = ids.length > 0;
  useEffect(() => {
    if (!any) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !(e.target instanceof Node) || !(list.current?.contains(e.target) || e.target === document.body)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      clear();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [any]);
  return { ids, has: (id: string) => chosen.has(id), click, toggle, clear };
}

export default function ChatSelection({ count, archived, onArchive, onDelete, onClear }: {
  count: number;
  archived: boolean;
  onArchive: () => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  const button = "shrink-0 rounded-md px-1.5 py-1 hover:bg-[var(--panel-2)]";
  return (
    <div role="group" aria-label="Selected chats" className="mb-2 ml-2 flex min-h-9 shrink-0 flex-wrap items-center gap-0.5 rounded-lg border border-[var(--bd)] bg-[var(--modal)] py-1 pl-2.5 pr-1 text-[0.8125rem]">
      <span role="status" style={{ minWidth: `${String(count).length}ch` }} className="flex h-5 flex-1 flex-wrap gap-x-1 overflow-hidden leading-5 tabular-nums text-[var(--txt-dim)]"><span>{count}</span>{" "}<span>selected</span></span>
      <button type="button" className={button} onClick={onArchive}>{archived ? "Unarchive" : "Archive"}</button>
      <button type="button" className={`${button} text-[var(--danger)]`} onClick={onDelete}>Delete</button>
      <button type="button" aria-label="Clear selection" onClick={onClear}
        className="ml-auto grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"><IconClose /></button>
    </div>
  );
}
