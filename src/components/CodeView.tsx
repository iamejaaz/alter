import { useLayoutEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from "react";

export interface CodeLine {
  html: string;
  number: string;
  kind?: "add" | "del" | "note";
}

export type LineRange = [from: number, to: number];

interface Props {
  label: string;
  lines: CodeLine[];
  picked?: LineRange;
  shown?: LineRange;
  onPick: (range: LineRange, focus: boolean) => void;
}

const mark = (root: HTMLElement, name: string, range?: LineRange) => {
  if (range) for (let i = range[0]; i <= range[1]; i++) root.children[i]?.classList.add(name);
  return () => { for (const line of [...root.getElementsByClassName(name)]) line.classList.remove(name); };
};

export default function CodeView({ label, lines, picked, shown, onPick }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const start = useRef(0);
  const html = useMemo(() => ({
    __html: lines.map(({ html, number, kind = "" }, i) => `<div class="code-line ${kind}" data-i="${i}" data-n="${number}">${html}</div>`).join(""),
  }), [lines]);
  useLayoutEffect(() => mark(root.current!, "picked", picked), [html, picked?.[0], picked?.[1]]);
  useLayoutEffect(() => mark(root.current!, "shown", shown), [html, shown]);

  const at = (target: EventTarget | null) => {
    const line = target instanceof Element ? target.closest<HTMLElement>(".code-line") : null;
    return line && root.current!.contains(line) && !line.classList.contains("note") ? Number(line.dataset.i) : undefined;
  };
  const pick = (to: number, extend: boolean, focus: boolean) => {
    if (!extend) start.current = to;
    let [from, end] = [Math.min(start.current, to), Math.max(start.current, to)];
    while (lines[from]?.kind === "note") from++;
    while (lines[end]?.kind === "note") end--;
    if (from <= end) onPick([from, end], focus);
  };
  const inNumbers = (event: MouseEvent) => {
    const first = root.current!.firstElementChild;
    return !!first && event.clientX - root.current!.parentElement!.getBoundingClientRect().left < parseFloat(getComputedStyle(first, "::before").width);
  };
  const down = (event: MouseEvent) => {
    const line = at(event.target);
    if (event.button || line === undefined) return;
    if (event.shiftKey) event.preventDefault();
    if (!inNumbers(event)) return;
    event.preventDefault();
    pick(line, event.shiftKey && !!picked, false);
    const move = (e: globalThis.MouseEvent) => {
      const over = at(document.elementFromPoint(e.clientX, e.clientY));
      if (over !== undefined) pick(over, true, false);
    };
    const up = (e: globalThis.MouseEvent) => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      const over = at(document.elementFromPoint(e.clientX, e.clientY));
      pick(over ?? line, true, true);
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  };
  const click = (event: MouseEvent) => {
    const line = at(event.target);
    if (line === undefined || inNumbers(event) || !event.shiftKey && !getSelection()?.isCollapsed) return;
    pick(line, event.shiftKey && !!picked, true);
  };
  const key = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (picked) return onPick(picked, true);
      const top = root.current!.parentElement!.getBoundingClientRect().top;
      const first = [...root.current!.children].findIndex((line, i) => lines[i].kind !== "note" && line.getBoundingClientRect().bottom > top + 1);
      if (first >= 0) pick(first, false, false);
    } else if (picked && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      let next = (picked[0] < start.current ? picked[0] : picked[1]) + step;
      while (lines[next]?.kind === "note") next += step;
      if (!lines[next]) return;
      pick(next, event.shiftKey, false);
      root.current!.children[next].scrollIntoView({ block: "nearest" });
    }
  };
  return (
    <div ref={root} role="group" tabIndex={0} aria-label={`${label}. Press Enter to choose a line, arrow keys to move, and Enter again to comment.`}
      className="code-lines hljs min-w-max focus-visible:outline-none" onMouseDown={down} onClick={click} onKeyDown={key} dangerouslySetInnerHTML={html} />
  );
}
