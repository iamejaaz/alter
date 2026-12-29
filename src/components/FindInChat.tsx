import { RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { foldPlaces, fold } from "../lib/chatSearch";
import { composing } from "../lib/escape";
import { IconArrowUp, IconClose, IconSearch } from "./Icons";

function messageMatch(el: HTMLElement, term: string) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest("button, time[data-message-time], .katex-mathml, .sr-only") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: Text[] = [];
  let raw = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
    raw += node.nodeValue ?? "";
  }
  const { low: text, at: place } = foldPlaces(raw);
  const found: { el: HTMLElement; node: Text; offset: number; end: Text; endOffset: number }[] = [];
  let node = 0;
  let before = 0;
  for (let from = text.indexOf(term); from >= 0; from = text.indexOf(term, from + term.length)) {
    const start = place(from);
    const end = place(from + term.length);
    while (start >= before + nodes[node].length) before += nodes[node++].length;
    let last = node;
    let lastBefore = before;
    while (end > lastBefore + nodes[last].length) lastBefore += nodes[last++].length;
    found.push({ el, node: nodes[node], offset: start - before, end: nodes[last], endOffset: end - lastBefore });
  }
  return found;
}

export function FindBar({ label, query, setQuery, count, index, empty, move, onClose }: {
  label: string;
  query: string;
  setQuery: (query: string) => void;
  count: number;
  index: number;
  empty: boolean;
  move: (by: number) => void;
  onClose: () => void;
}) {
  return (
    <div role="search" className="mr-4 mb-2 flex shrink-0 self-end max-w-[calc(100%-2rem)] items-center gap-2 rounded-xl border border-[var(--bd)] bg-[var(--modal)] pl-3 pr-1 py-1 text-sm shadow-lg"
      onKeyDown={(event) => {
        if (composing(event.nativeEvent)) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}>
      <IconSearch />
      <input aria-label={label} autoFocus type="text" placeholder={label} value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(event) => {
          if (composing(event.nativeEvent) || event.key !== "Enter") return;
          event.preventDefault();
          event.stopPropagation();
          move(event.shiftKey ? -1 : 1);
        }}
        className="min-w-0 flex-1 bg-transparent outline-none" />
      <span role="status" className="shrink-0 text-[0.8125rem] tabular-nums text-[var(--txt-dim)]">{count ? `${index + 1} / ${count}` : empty && "No matches"}</span>
      <div onMouseDown={event => event.preventDefault()} className="flex shrink-0 [&_button]:grid [&_button]:h-7 [&_button]:w-7 [&_button]:place-items-center [&_button]:rounded-lg [&_button:enabled:hover]:bg-[var(--panel-2)] [&_button:disabled]:opacity-40">
        <button aria-label="Previous match" disabled={!count} onClick={() => move(-1)}><IconArrowUp /></button>
        <button aria-label="Next match" disabled={!count} onClick={() => move(1)}><span className="rotate-180"><IconArrowUp /></span></button>
        <button aria-label="Close search" onClick={onClose}><IconClose /></button>
      </div>
    </div>
  );
}

export default function FindInChat({ container, onSearch, onJump, onClose, initial = "" }: {
  initial?: string;
  container: RefObject<HTMLDivElement>;
  onSearch: (term: string) => void;
  onJump: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initial);
  const [term, setTerm] = useState("");
  const wanted = fold(query).trim();
  const search = () => {
    if (wanted) onSearch(wanted);
    setTerm(wanted);
    setIndex(0);
  };
  useEffect(() => {
    if (wanted === term) return;
    const timer = setTimeout(search, wanted && query !== initial ? 150 : 0);
    return () => clearTimeout(timer);
  }, [wanted, term]);
  const [matches, setMatches] = useState<ReturnType<typeof messageMatch>>([]);
  const [index, setIndex] = useState(0);
  const [jump, setJump] = useState(0);
  const jumped = useRef(0);
  const count = matches.length;
  const hit = matches[index];
  const move = (by: number) => {
    if (wanted !== term) search();
    else if (count) {
      setIndex((i) => (i + by + count) % count);
      setJump((n) => n + 1);
    }
  };
  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const find = () => {
      const next = term ? Array.from(root.querySelectorAll<HTMLElement>("[data-chat-message]"))
        .flatMap(el => messageMatch(el, term)) : [];
      setMatches((old) => next.length || old.length ? next : old);
      setIndex((i) => Math.min(i, Math.max(0, next.length - 1)));
    };
    find();
    setJump((n) => n + 1);
    if (!term) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      timer ??= setTimeout(() => {
        timer = undefined;
        find();
      }, 500);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [container, term]);
  useLayoutEffect(() => {
    const root = container.current;
    const highlights = window.CSS?.highlights;
    const parent = hit?.node.parentElement;
    if (!root || !parent || !root.contains(parent)) return;
    const jumping = jumped.current !== jump;
    jumped.current = jump;
    if (jumping) {
      for (let el: HTMLElement | null = parent; el && el !== root; el = el.parentElement) {
        if (el instanceof HTMLDetailsElement) el.open = true;
      }
      parent.closest(".folded-text[data-long]:not([data-open])")?.querySelector<HTMLButtonElement>(":scope > button")?.click();
      parent.closest(".drawing")?.querySelector<HTMLButtonElement>(':scope > button[aria-expanded="false"]')?.click();
      parent.closest(".code-box")?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click();
    }
    const range = document.createRange();
    range.setStart(hit.node, hit.offset);
    range.setEnd(hit.end, Math.min(hit.endOffset, hit.end.length));
    const rect = range.getBoundingClientRect();
    if (jumping) {
      root.scrollTop += rect.top - root.getBoundingClientRect().top + (rect.height - root.clientHeight) / 2;
      onJump();
    }
    if (window.Highlight) highlights?.set("chat-find", new Highlight(range));
    hit.el.classList.add("chat-match");
    return () => {
      highlights?.delete("chat-find");
      hit.el.classList.remove("chat-match");
    };
  }, [container, hit?.node, hit?.offset, hit?.end, hit?.endOffset, jump]);
  return <FindBar label="Find in chat" query={query} setQuery={setQuery} count={wanted ? count : 0} index={index} empty={!!wanted && wanted === term} move={move} onClose={onClose} />;
}
