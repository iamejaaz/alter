import { RefObject, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { drawNear } from "./Markdown";
import { foldPlaces, fold, mayShow } from "../lib/chatSearch";
import { composing } from "../lib/escape";
import { countIn, readMessage, textNodes, type MessageRow } from "../lib/messageText";
import type { Message } from "../lib/store";
import { IconArrowUp, IconClose, IconSearch } from "./Icons";

type Hit = { el: HTMLElement; node: Text; offset: number; end: Text; endOffset: number };
type Row = MessageRow & { text?: ReturnType<typeof readMessage> };
type Count = { row: MessageRow; times: number; drawn: boolean };

function messageMatch(el: HTMLElement, term: string) {
  const { nodes, raw } = textNodes(el);
  const { low: text, at: place } = foldPlaces(raw);
  const found: Hit[] = [];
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

const shown = ["role", "content", "quote", "peer", "sentTo", "attachments", "pictures", "resume", "failed"] as const;
const sameRow = (a: MessageRow, b: MessageRow) => a.failed === b.failed && a.live === b.live && (a.m === b.m || shown.every(key => a.m[key] === b.m[key]));

function FindBar({ label, query, setQuery, count, more, index, empty, move, onClose }: {
  label: string;
  query: string;
  setQuery: (query: string) => void;
  count: number;
  more?: boolean;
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
      <span role="status" className="shrink-0 text-[0.8125rem] tabular-nums text-[var(--txt-dim)]">{count ? `${index + 1} / ${count}${more ? "+" : ""}` : empty && "No matches"}</span>
      <div onMouseDown={event => event.preventDefault()} className="flex shrink-0 [&_button]:grid [&_button]:h-7 [&_button]:w-7 [&_button]:place-items-center [&_button]:rounded-lg [&_button:enabled:hover]:bg-[var(--panel-2)] [&_button:disabled]:opacity-40">
        <button aria-label="Previous match" disabled={!count} onClick={() => move(-1)}><IconArrowUp /></button>
        <button aria-label="Next match" disabled={!count} onClick={() => move(1)}><span className="rotate-180"><IconArrowUp /></span></button>
        <button aria-label="Close search" onClick={onClose}><IconClose /></button>
      </div>
    </div>
  );
}

export default function FindInChat({ container, items, last, base, start, end, onSearch, onShow, onJump, onClose, initial = "" }: {
  initial?: string;
  container: RefObject<HTMLDivElement>;
  items: { kind: string; m?: Message; i?: number; index?: number }[];
  last: number;
  base?: string | null;
  start: number;
  end?: number;
  onSearch: () => void;
  onShow: (at: number) => void;
  onJump: (row: HTMLElement) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initial);
  const [term, setTerm] = useState("");
  const wanted = fold(query).trim();
  const search = () => {
    if (wanted) onSearch();
    setTerm(wanted);
  };
  useEffect(() => {
    if (wanted === term) return;
    const timer = setTimeout(search, wanted && query !== initial ? 150 : 0);
    return () => clearTimeout(timer);
  }, [wanted, term]);
  const rows = useMemo(() => {
    const failed = new Set(items.map(item => item.kind === "failed" ? item.index : undefined));
    return items.flatMap((item, at): Row[] => item.m && !item.m.handoff
      ? [{ m: item.m, i: item.i!, at, live: item.i === last, failed: !!item.m.failed && !failed.has(item.i) }] : []);
  }, [items, last]);
  const latest = useRef({ rows, term, base, start, end, onShow });
  latest.current = { rows, term, base, start, end, onShow };
  const texts = useRef<Row[]>([]);
  const counts = useRef<Count[]>([]);
  const drawn = useRef(new Map<number, Hit[]>());
  const place = useRef({ row: -1, nth: 0 });
  const steps = useRef(0);
  const run = useRef(0);
  const later = useRef(() => {});
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const jump = useRef(0);
  const jumped = useRef(0);
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  const next = (by: number) => {
    const { row, nth } = place.current;
    const list = counts.current;
    if (nth + by >= 0 && nth + by < (list[row]?.times ?? 0)) return { row, nth: nth + by };
    const find = (from: number) => {
      for (let i = from; i >= 0 && i < list.length; i += by) if (list[i].times) return { row: i, nth: by > 0 ? 0 : list[i].times - 1 };
    };
    return find(by > 0 ? row + 1 : Math.min(row, list.length) - 1) ??
      (list.length >= latest.current.rows.length ? find(by > 0 ? 0 : list.length - 1) : undefined);
  };
  const show = () => {
    const { rows, start, end, onShow } = latest.current;
    const at = rows[place.current.row]?.at;
    const row = at !== undefined && container.current?.querySelector(`[data-chat-message][data-index="${rows[place.current.row].i}"]`);
    if (row) drawNear(row.querySelectorAll("[data-undrawn]"));
    if (at !== undefined && jumped.current !== jump.current && (at < start || (at === start && at > 0) || at >= (end ?? Infinity) - 1)) onShow(at);
  };
  const go = () => {
    while (steps.current) {
      const by = Math.sign(steps.current);
      const to = next(by);
      if (!to) return;
      place.current = to;
      steps.current -= by;
      if (steps.current) continue;
      jump.current++;
      show();
      redraw();
    }
  };
  const settle = () => {
    go();
    const { row, nth } = place.current;
    const times = counts.current[row]?.times ?? 0;
    if (steps.current || nth < times) return;
    place.current = times ? { row, nth: times - 1 } : next(1) ?? { row: -1, nth: 0 };
    show();
  };
  const scan = async (settled: boolean) => {
    const mine = ++run.current;
    await null;
    if (mine !== run.current) return;
    const { rows, term, base } = latest.current;
    const list = counts.current;
    list.length = Math.min(list.length, rows.length);
    let until = performance.now() + 10;
    let tell = 0;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const hits = drawn.current.get(i);
      const known = list[i];
      const same = known && sameRow(known.row, row);
      if (hits && settled) list[i] = { row, times: hits.length, drawn: true };
      else if (!same || (!hits && known.drawn)) {
        let text = texts.current[i];
        if (!text || !sameRow(text, row)) texts.current[i] = text = { ...row };
        const times = text.text || mayShow(row.m, term) ? await countIn(await (text.text ??= readMessage(row, base)), term) : 0;
        if (mine !== run.current) return;
        list[i] = { row, times, drawn: false };
      }
      if (steps.current && list[i].times) go();
      if (mine !== run.current) return;
      if (performance.now() < until) continue;
      if (performance.now() > tell) {
        tell = performance.now() + 200;
        redraw();
      }
      await new Promise(done => setTimeout(done));
      if (mine !== run.current) return;
      until = performance.now() + 10;
    }
    settle();
    redraw();
  };
  const look = (settled = true) => {
    const root = container.current;
    const { rows, term } = latest.current;
    drawn.current = new Map();
    if (!root || !term) return redraw();
    const places = new Map(rows.map((row, i) => [String(row.i), i]));
    for (const el of root.querySelectorAll<HTMLElement>("[data-chat-message]")) {
      const at = places.get(el.dataset.index!);
      if (at !== undefined && !el.querySelector("[data-undrawn]")) drawn.current.set(at, messageMatch(el, term));
    }
    redraw();
    void scan(settled);
  };
  const move = (by: number) => {
    if (wanted !== term) return search();
    if (!count && counts.current.length >= rows.length) return;
    steps.current = by < 0 && place.current.row < 0 ? by : steps.current + by;
    go();
  };
  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    counts.current = [];
    place.current = { row: -1, nth: 0 };
    steps.current = 1;
    look();
    if (!term) return;
    later.current = () => {
      timer.current ??= setTimeout(() => {
        timer.current = undefined;
        look();
      }, 500);
    };
    const observer = new MutationObserver(later.current);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      clearTimeout(timer.current);
      timer.current = undefined;
      later.current = () => {};
      run.current++;
    };
  }, [container, term]);
  useLayoutEffect(() => {
    if (!term) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    look(false);
    later.current();
  }, [start, end]);
  useLayoutEffect(() => later.current(), [rows]);
  const count = counts.current.reduce((sum, { times }) => sum + times, 0);
  const index = counts.current.slice(0, Math.max(0, place.current.row)).reduce((sum, { times }) => sum + times, place.current.nth);
  const hits = drawn.current.get(place.current.row);
  const hit = hits?.length === counts.current[place.current.row]?.times ? hits?.[place.current.nth] : undefined;
  useLayoutEffect(() => {
    const root = container.current;
    const highlights = window.CSS?.highlights;
    const parent = hit?.node.parentElement;
    if (!root || !parent || !root.contains(parent)) return;
    const jumping = jumped.current !== jump.current;
    const undrawn = jumping ? hit.el.querySelectorAll("[data-undrawn]") : [];
    if (undrawn.length) {
      drawNear(undrawn);
      jump.current++;
      return look(false);
    }
    jumped.current = jump.current;
    if (jumping) {
      for (let el: HTMLElement | null = parent; el && el !== root; el = el.parentElement) {
        if (el instanceof HTMLDetailsElement) el.open = true;
      }
      parent.closest(".folded-text[data-long]:not([data-open])")?.querySelector<HTMLButtonElement>(":scope > button")?.click();
      parent.closest(".message-quote")?.classList.remove("line-clamp-3");
      parent.closest(".drawing")?.querySelector<HTMLButtonElement>(':scope > button[aria-expanded="false"]')?.click();
      parent.closest(".code-box")?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click();
    }
    const range = document.createRange();
    range.setStart(hit.node, hit.offset);
    range.setEnd(hit.end, Math.min(hit.endOffset, hit.end.length));
    const rect = range.getBoundingClientRect();
    if (jumping) {
      for (let el = parent; el !== root; el = el.parentElement!) {
        if (el.scrollWidth <= el.clientWidth || !/auto|scroll/.test(getComputedStyle(el).overflowX)) continue;
        const [match, box] = [range.getBoundingClientRect(), el.getBoundingClientRect()];
        if (match.left < box.left || match.right > box.right) el.scrollLeft += match.left - box.left + (match.width - el.clientWidth) / 2;
      }
      root.scrollTop += rect.top - root.getBoundingClientRect().top + (rect.height - root.clientHeight) / 2;
      onJump(hit.el);
    }
    if (window.Highlight) highlights?.set("chat-find", new Highlight(range));
    hit.el.classList.add("chat-match");
    return () => {
      highlights?.delete("chat-find");
      hit.el.classList.remove("chat-match");
    };
  }, [container, hit?.node, hit?.offset, hit?.end, hit?.endOffset, jump.current]);
  return <FindBar label="Find in chat" query={query} setQuery={setQuery} count={wanted ? count : 0} more={counts.current.length < rows.length} index={index} empty={!!wanted && wanted === term && counts.current.length >= rows.length} move={move} onClose={onClose} />;
}
