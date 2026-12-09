import { RefObject, useLayoutEffect, useRef, useState } from "react";
import { IconArrowUp, IconClose, IconSearch } from "./Icons";

export default function FindInChat({ container, onClose }: {
  container: RefObject<HTMLDivElement>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(0);
  const matches = useRef<HTMLElement[]>([]);
  const move = (by: number) => {
    if (count) setIndex((i) => (i + by + count) % count);
  };
  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const term = query.toLowerCase().trim();
    const find = () => {
      matches.current = term ? Array.from(root.querySelectorAll<HTMLElement>("[data-chat-message]"))
        .filter((el) => el.textContent?.toLowerCase().includes(term)) : [];
      setCount(matches.current.length);
      setIndex((i) => Math.min(i, Math.max(0, matches.current.length - 1)));
    };
    find();
    if (!term) return;
    const observer = new MutationObserver(find);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [container, query]);
  useLayoutEffect(() => {
    const hit = matches.current[index];
    if (!hit) return;
    hit.classList.add("chat-match");
    hit.scrollIntoView({ block: "center" });
    return () => hit.classList.remove("chat-match");
  }, [query, index, count]);
  return (
    <div role="search" className="absolute right-4 top-12 z-20 flex max-w-[calc(100%-2rem)] items-center gap-2 rounded-xl border border-[var(--bd)] bg-[var(--modal)] pl-3 pr-1 py-1 text-sm shadow-lg"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" || event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") onClose();
          else move(event.shiftKey ? -1 : 1);
        }
      }}>
      <IconSearch />
      <input aria-label="Find in chat" autoFocus type="text" placeholder="Find in chat" value={query}
        onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
        className="min-w-0 flex-1 bg-transparent outline-none" />
      <span role="status" className="shrink-0 text-[0.8125rem] tabular-nums text-[var(--txt-dim)]">{query.trim() && (count ? `${index + 1} / ${count}` : "No matches")}</span>
      <div className="flex shrink-0 [&_button]:grid [&_button]:h-7 [&_button]:w-7 [&_button]:place-items-center [&_button]:rounded-lg [&_button:enabled:hover]:bg-[var(--panel-2)] [&_button:disabled]:opacity-40">
        <button aria-label="Previous message" disabled={!count} onClick={() => move(-1)}><IconArrowUp /></button>
        <button aria-label="Next message" disabled={!count} onClick={() => move(1)}><span className="rotate-180"><IconArrowUp /></span></button>
        <button aria-label="Close search" onClick={onClose}><IconClose /></button>
      </div>
    </div>
  );
}
