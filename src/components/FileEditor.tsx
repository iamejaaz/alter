import { useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { composing } from "../lib/escape";
import { isShortcut } from "../lib/shortcuts";
import { FindBar } from "./FindInChat";

interface Props {
  name: string;
  text: string;
  line: MutableRefObject<number>;
  onChange: (text: string) => void;
  onSave: () => void;
  onDone: () => void;
}

const count = (text: string) => {
  let lines = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines++;
  return lines;
};

const places = (text: string, query: string) => {
  const all = text.replace(/İ/g, "I").toLowerCase();
  const term = query.replace(/İ/g, "I").toLowerCase();
  const found: number[] = [];
  if (term) for (let i = all.indexOf(term); i >= 0; i = all.indexOf(term, i + term.length)) found.push(i);
  return found;
};

export default function FileEditor({ name, text, line, onChange, onSave, onDone }: Props) {
  const box = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState<string>();
  const [hit, setHit] = useState({ found: [] as number[], index: 0, jump: false });
  const { found, index, jump } = hit;
  const mark = useRef<HTMLElement>(null);
  const [lines, setLines] = useState(() => count(text));
  const numbers = useMemo(() => Array.from({ length: lines }, (_, i) => i + 1).join("\n"), [lines]);
  const indent = useMemo(() => text.match(/^(\t| {2,8})\S/m)?.[1] ?? "  ", []);
  useLayoutEffect(() => {
    const area = box.current!;
    let from = 0;
    for (let i = 1; i < line.current; i++) from = text.indexOf("\n", from) + 1 || from;
    area.setSelectionRange(from, from);
    area.focus({ preventScroll: true });
    area.scrollTop = (line.current - 1) * parseFloat(getComputedStyle(area).lineHeight);
  }, []);
  const from = found[index];
  const value = box.current?.value ?? "";
  const place = () => {
    const area = box.current!;
    if (mark.current) mark.current.parentElement!.style.transform = `translate(${-area.scrollLeft}px, ${-area.scrollTop}px)`;
  };
  useLayoutEffect(() => {
    const area = box.current!;
    if (jump && mark.current) {
      const { offsetTop, offsetLeft, offsetWidth } = mark.current;
      area.setSelectionRange(from, from + query!.length);
      area.scrollTop = offsetTop - area.clientHeight / 2;
      area.scrollLeft = offsetLeft + offsetWidth < area.clientWidth ? 0 : offsetLeft - area.clientWidth / 2;
    }
    place();
  }, [hit]);
  const search = (query: string) => {
    const found = places(box.current!.value, query);
    const start = box.current!.selectionStart;
    setQuery(query);
    setHit({ found, index: Math.max(0, found.findIndex(at => at >= start)), jump: true });
  };
  const closeFind = () => {
    setQuery(undefined);
    box.current!.focus({ preventScroll: true });
  };
  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col bg-[var(--code-bg)]" onKeyDown={event => {
      if (composing(event.nativeEvent)) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        return onSave();
      }
      if (!isShortcut(event.nativeEvent, "find")) return;
      event.preventDefault();
      if (query === undefined) search("");
      else root.current!.querySelector("input")?.select();
    }}>
      {query !== undefined && <div className="flex flex-col pt-2">
        <FindBar label="Find in file" query={query} setQuery={search} count={found.length} index={index} empty={!!query}
          move={by => found.length && setHit({ found, index: (index + by + found.length) % found.length, jump: true })} onClose={closeFind} />
      </div>}
      <div className="code-lines flex min-h-0 flex-1 overflow-hidden">
        <pre ref={gutter} aria-hidden="true" className="m-0 shrink-0 select-none px-2 text-right text-[var(--txt-faint)]" style={{ font: "inherit" }}>{numbers}</pre>
        <div className="relative flex min-w-0 flex-1 overflow-hidden">
          <textarea ref={box} defaultValue={text} aria-label={`Edit ${name}`} wrap="off" spellCheck={false} autoCapitalize="off" autoCorrect="off"
            className="min-w-0 flex-1 resize-none overflow-auto whitespace-pre bg-transparent pl-3 text-[var(--code-txt)] outline-none"
            style={{ font: "inherit", tabSize: "inherit" }}
            onScroll={event => {
              const top = event.currentTarget.scrollTop;
              gutter.current!.style.transform = `translateY(${-top}px)`;
              place();
              line.current = Math.round(top / parseFloat(getComputedStyle(event.currentTarget).lineHeight)) + 1;
            }}
            onChange={event => {
              setLines(count(event.target.value));
              onChange(event.target.value);
              if (query === undefined) return;
              const found = places(event.target.value, query);
              const caret = event.target.selectionStart;
              setHit({ found, index: Math.max(0, found.findIndex(at => at >= caret)), jump: false });
            }}
            onKeyDown={event => {
              if (composing(event.nativeEvent)) return;
              if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey) {
                event.preventDefault();
                document.execCommand("insertText", false, indent);
              } else if (event.key === "Escape") {
                event.preventDefault();
                if (query === undefined) onDone();
                else closeFind();
              }
            }} />
          {query && from !== undefined && (
            <pre aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 m-0 pl-3" style={{ font: "inherit" }}>
              {"\n".repeat(count(value.slice(0, from)) - 1)}{value.slice(value.lastIndexOf("\n", from - 1) + 1, from)}<mark ref={mark} className="visible bg-[#f5c542] text-[#18181b]">{value.slice(from, from + query.length)}</mark>
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
