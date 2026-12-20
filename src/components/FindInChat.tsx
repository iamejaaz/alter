import { RefObject, useLayoutEffect, useState } from "react";
import { IconArrowUp, IconClose, IconSearch } from "./Icons";

function messageMatch(el: HTMLElement, term: string) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest("button, time[data-message-time]") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: Text[] = [];
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
    text += node.nodeValue;
  }
  let offset = text.toLowerCase().indexOf(term);
  if (offset < 0) return [];
  for (const node of nodes) {
    const length = node.data.toLowerCase().length;
    if (offset < length) return [{ el, node, offset: Math.min(offset, node.length - 1) }];
    offset -= length;
  }
  return [];
}

export default function FindInChat({ container, onSearch, onClose }: {
  container: RefObject<HTMLDivElement>;
  onSearch: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<ReturnType<typeof messageMatch>>([]);
  const [index, setIndex] = useState(0);
  const count = matches.length;
  const hit = matches[index];
  const move = (by: number) => {
    if (count) setIndex((i) => (i + by + count) % count);
  };
  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const term = query.toLowerCase().trim();
    const find = () => {
      const next = term ? Array.from(root.querySelectorAll<HTMLElement>("[data-chat-message]"))
        .flatMap(el => messageMatch(el, term)) : [];
      setMatches(next);
      setIndex((i) => Math.min(i, Math.max(0, next.length - 1)));
    };
    find();
    if (!term) return;
    const observer = new MutationObserver(find);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [container, query]);
  useLayoutEffect(() => {
    const root = container.current;
    const parent = hit?.node.parentElement;
    if (!root || !parent || !root.contains(parent)) return;
    for (let el: HTMLElement | null = parent; el && el !== root; el = el.parentElement) {
      if (el instanceof HTMLDetailsElement) el.open = true;
    }
    parent.closest(".code-box")?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click();
    const range = document.createRange();
    range.setStart(hit.node, hit.offset);
    range.setEnd(hit.node, hit.offset + 1);
    const rect = range.getBoundingClientRect();
    root.scrollTop += rect.top - root.getBoundingClientRect().top + (rect.height - root.clientHeight) / 2;
    hit.el.classList.add("chat-match");
    return () => hit.el.classList.remove("chat-match");
  }, [container, hit?.node, hit?.offset]);
  return (
    <div role="search" className="mr-4 mb-2 flex shrink-0 self-end max-w-[calc(100%-2rem)] items-center gap-2 rounded-xl border border-[var(--bd)] bg-[var(--modal)] pl-3 pr-1 py-1 text-sm shadow-lg"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}>
      <IconSearch />
      <input aria-label="Find in chat" autoFocus type="text" placeholder="Find in chat" value={query}
        onChange={(e) => {
          const value = e.target.value;
          if (value.trim()) onSearch();
          setQuery(value);
          setIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key !== "Enter") return;
          event.preventDefault();
          event.stopPropagation();
          move(event.shiftKey ? -1 : 1);
        }}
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
