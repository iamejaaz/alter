import { useLayoutEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from "react";

export interface CodeLine {
  html: string;
  number: string;
  kind?: "add" | "del" | "note";
  place?: { row: number; side?: "left" | "right"; other?: string };
}

export type LineRange = [from: number, to: number];

interface Props {
  label: string;
  lines: CodeLine[];
  picked?: LineRange;
  shown?: LineRange;
  onPick: (range: LineRange, focus: boolean, look?: boolean) => boolean;
}

const BLOCK = 200;
const linesIn = (root: HTMLElement) => root.getElementsByClassName("code-line");

const mark = (root: HTMLElement, name: string, range?: LineRange) => {
  if (range) for (let i = range[0]; i <= range[1]; i++) linesIn(root)[i]?.classList.add(name);
  return () => { for (const line of [...root.getElementsByClassName(name)]) line.classList.remove(name); };
};

const row = ({ html, number, kind, place }: CodeLine, i: number) => {
  if (!place) return `<div class="code-line ${kind ?? ""}" data-i="${i}" data-n="${number}">${html}</div>`;
  const inside = place.other === undefined ? html : `<div class="half" data-n="${number}">${html}</div><div class="half right" data-n="${place.other}">${html}</div>`;
  return `<div class="code-line ${kind ?? ""} ${place.side ? `half ${place.side}` : "both"}" style="grid-row:${place.row}" data-i="${i}" data-n="${number}">${inside}</div>`;
};

const columns = ({ html, number }: CodeLine) => {
  const text = html.replace(/<[^>]*>/g, "").replace(/&#?\w+;/g, " ");
  return number.length + text.length + 3 * (text.split("\t").length - 1) + (text.match(/[^\x00-\x7f]/g)?.length ?? 0);
};

const blocks = (lines: CodeLine[]) => {
  const rows = lines.map(row);
  if (lines[0]?.place) return rows.join("");
  let html = "";
  for (let i = 0; i < rows.length; i += BLOCK) {
    const part = lines.slice(i, i + BLOCK);
    html += `<div class="code-block" style="--lines:${part.length};--columns:${Math.max(...part.map(columns))}">${rows.slice(i, i + BLOCK).join("")}</div>`;
  }
  return html;
};

export default function CodeView({ label, lines, picked, shown, onPick }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const start = useRef(0);
  const html = useMemo(() => ({
    __html: blocks(lines),
  }), [lines]);
  const split = !!lines[0]?.place;
  useLayoutEffect(() => mark(root.current!, "picked", picked), [html, picked?.[0], picked?.[1]]);
  useLayoutEffect(() => mark(root.current!, "shown", shown), [html, shown]);

  const at = (target: EventTarget | null) => {
    const line = target instanceof Element ? target.closest<HTMLElement>(".code-line") : null;
    return line && root.current?.contains(line) && !line.classList.contains("note") ? Number(line.dataset.i) : undefined;
  };
  const pick = (to: number, extend: boolean, focus: boolean, look?: boolean) => {
    const before = start.current;
    if (!extend) start.current = to;
    let [from, end] = [Math.min(start.current, to), Math.max(start.current, to)];
    while (lines[from]?.kind === "note") from++;
    while (lines[end]?.kind === "note") end--;
    if (from <= end && !onPick([from, end], focus, look)) start.current = before;
  };
  const inNumbers = (event: MouseEvent) => {
    const half = split && (event.target as Element).closest(".half");
    const first = half || (event.target as Element).closest(".code-line");
    return !!first && event.clientX - (half || root.current!.parentElement!).getBoundingClientRect().left < parseFloat(getComputedStyle(first, "::before").width);
  };
  const down = (event: MouseEvent) => {
    const line = at(event.target);
    if (event.button || line === undefined) return;
    if (split) root.current!.dataset.side = (event.target as Element).closest(".right") ? "right" : "left";
    if (event.shiftKey) event.preventDefault();
    if (!inNumbers(event)) return;
    event.preventDefault();
    pick(line, event.shiftKey && !!picked, false);
    let last = line;
    const move = (e: globalThis.MouseEvent) => {
      const over = at(document.elementFromPoint(e.clientX, e.clientY));
      if (over !== undefined) pick(last = over, true, false);
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      if (root.current) pick(last, true, true);
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  };
  const click = (event: MouseEvent) => {
    const line = at(event.target);
    if (line === undefined || inNumbers(event) || !event.shiftKey && !getSelection()?.isCollapsed) return;
    pick(line, event.shiftKey && !!picked, true, !event.shiftKey);
  };
  const key = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (picked) return void onPick(picked, true);
      const top = root.current!.parentElement!.getBoundingClientRect().top;
      const first = [...linesIn(root.current!)].findIndex((line, i) => lines[i].kind !== "note" && line.getBoundingClientRect().bottom > top + 1);
      if (first >= 0) pick(first, false, false);
    } else if (picked && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      let next = (picked[0] < start.current ? picked[0] : picked[1]) + step;
      while (lines[next]?.kind === "note") next += step;
      if (!lines[next]) return;
      pick(next, event.shiftKey, false);
      linesIn(root.current!)[next].scrollIntoView({ block: "nearest" });
    }
  };
  return (
    <div ref={root} role="group" tabIndex={0} aria-label={`${label}. Press Enter to choose a line, arrow keys to move, and Enter again to comment.`}
      className={`code-lines hljs focus-visible:outline-none ${split ? "split" : "min-w-max"}`} onMouseDown={down} onClick={click} onKeyDown={key} dangerouslySetInnerHTML={html} />
  );
}
