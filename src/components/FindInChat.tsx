import { RefObject, useLayoutEffect, useRef, useState } from "react";
import { IconSearch } from "./Icons";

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
    <div role="search" className="absolute right-4 top-12 z-20 flex max-w-[94%] items-center gap-2 rounded-xl border border-[var(--bd)] bg-[var(--modal)] px-3 py-2 text-[0.9375rem] shadow-lg"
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
      <span role="status" className="shrink-0 text-sm tabular-nums text-[var(--txt-dim)]">{query.trim() && (count ? `${index + 1} / ${count}` : "No matches")}</span>
      <button aria-label="Previous message" disabled={!count} onClick={() => move(-1)}>↑</button>
      <button aria-label="Next message" disabled={!count} onClick={() => move(1)}>↓</button>
      <button aria-label="Close search" onClick={onClose}>×</button>
    </div>
  );
}
