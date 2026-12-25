import { useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";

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

export default function FileEditor({ name, text, line, onChange, onSave, onDone }: Props) {
  const box = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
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
  return (
    <div className="code-lines flex min-h-0 flex-1 overflow-hidden">
      <pre ref={gutter} aria-hidden="true" className="m-0 shrink-0 select-none px-2 text-right text-[var(--txt-faint)]" style={{ font: "inherit" }}>{numbers}</pre>
      <textarea ref={box} defaultValue={text} aria-label={`Edit ${name}`} wrap="off" spellCheck={false} autoCapitalize="off" autoCorrect="off"
        className="min-w-0 flex-1 resize-none overflow-auto whitespace-pre bg-transparent pl-3 text-[var(--code-txt)] outline-none"
        style={{ font: "inherit", tabSize: "inherit" }}
        onScroll={event => {
          const top = event.currentTarget.scrollTop;
          gutter.current!.style.transform = `translateY(${-top}px)`;
          line.current = Math.round(top / parseFloat(getComputedStyle(event.currentTarget).lineHeight)) + 1;
        }}
        onChange={event => {
          setLines(count(event.target.value));
          onChange(event.target.value);
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "s") {
            event.preventDefault();
            onSave();
          } else if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey) {
            event.preventDefault();
            document.execCommand("insertText", false, indent);
          } else if (event.key === "Escape") {
            event.preventDefault();
            onDone();
          }
        }} />
    </div>
  );
}
