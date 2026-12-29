import { useEffect, useRef, useState } from "react";
import { composing } from "../lib/escape";
import { invoke } from "@tauri-apps/api/core";
import { IconArrowUp, IconClose, IconSearch } from "./Icons";

export default function PageFind({ target, asked, onFound, onClose }: { target: string; asked: number; onFound: () => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [missing, setMissing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const last = useRef(0);
  const find = async (text: string, back = false, restart = false) => {
    const mine = ++last.current;
    const found = await invoke<boolean>("pane_find", { target, text, back, restart }).catch(() => false);
    if (mine !== last.current) return;
    setMissing(!!text && !found);
    onFound();
  };
  useEffect(() => input.current?.select(), [asked]);
  return (
    <div role="search" className="absolute right-2 top-full z-20 mt-2 flex max-w-[calc(100%-1rem)] items-center gap-2 rounded-xl border border-[var(--bd)] bg-[var(--modal)] py-1 pl-3 pr-1 text-sm shadow-lg"
      onKeyDown={(e) => {
        if (composing(e.nativeEvent) || e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}>
      <IconSearch />
      <input ref={input} aria-label="Find in page" type="text" placeholder="Find in page" value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          void find(e.target.value, false, true);
        }}
        onKeyDown={(e) => {
          if (composing(e.nativeEvent) || e.key !== "Enter") return;
          e.preventDefault();
          if (query) void find(query, e.shiftKey);
        }}
        className="min-w-0 flex-1 bg-transparent text-[var(--txt)] outline-none" />
      <span role="status" className="shrink-0 text-[0.8125rem] text-[var(--txt-dim)]">{missing && "No matches"}</span>
      <div className="flex shrink-0 [&_button:disabled]:opacity-40 [&_button:enabled:hover]:bg-[var(--panel-2)] [&_button]:grid [&_button]:h-7 [&_button]:w-7 [&_button]:place-items-center [&_button]:rounded-lg">
        <button aria-label="Previous match" disabled={!query || missing} onClick={() => void find(query, true)}><IconArrowUp /></button>
        <button aria-label="Next match" disabled={!query || missing} onClick={() => void find(query)}><span className="rotate-180"><IconArrowUp /></span></button>
        <button aria-label="Close search" onClick={onClose}><IconClose /></button>
      </div>
    </div>
  );
}
