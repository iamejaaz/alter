import type { MouseEvent as ReactMouseEvent } from "react";

type Span = [number, number];
let pressed: { shown: HTMLElement; value: string; char?: number; at: number } | undefined;

function hit(field: HTMLTextAreaElement, shown: HTMLElement, gap: number, x: number, y: number) {
  const view = shown.closest("[data-composer-view]") ?? shown;
  const box = view.getBoundingClientRect();
  if (y < box.top) view.scrollTop -= 12;
  if (y > box.bottom) view.scrollTop += 12;
  x = Math.max(box.left + 1, Math.min(box.right - 2, x));
  y = Math.max(box.top + 1, Math.min(box.bottom - 2, y));
  shown.style.pointerEvents = "auto";
  field.style.pointerEvents = "none";
  const caret = document.caretRangeFromPoint(x, y);
  shown.style.pointerEvents = field.style.pointerEvents = "";
  if (!caret || !shown.contains(caret.startContainer)) return;
  const { startContainer: node, startOffset: offset } = caret;
  const before = document.createRange();
  before.setStart(shown, 0);
  before.setEnd(node, offset);
  const place = before.toString().length;
  const added = shown.textContent!.length - field.value.length;
  const under = node instanceof Text ? [offset, offset - 1].find(i => {
    if (i < 0 || i >= node.length) return false;
    const letter = document.createRange();
    letter.setStart(node, i);
    letter.setEnd(node, i + 1);
    return [...letter.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  }) : undefined;
  const real = (n: number) => n <= gap ? n : Math.max(gap, n - added);
  const letter = under === undefined ? undefined : place - offset + under;
  return { at: real(place), char: letter === undefined || (letter >= gap && letter < gap + added) ? undefined : real(letter) };
}

function wordAt(value: string, char: number): Span {
  for (const { index, segment } of new Intl.Segmenter(undefined, { granularity: "word" }).segment(value)) {
    if (char < index + segment.length) return [index, index + segment.length];
  }
  return [value.length, value.length];
}

export function pointAtSpoken(e: ReactMouseEvent<HTMLTextAreaElement>, shown: HTMLElement, place: Span, hold: (span?: Span) => void) {
  if (e.button !== 0) return;
  const field = e.currentTarget;
  const { value, selectionStart, selectionEnd } = field;
  const gap = place[1];
  const clicks = e.detail;
  const [x, y] = [e.clientX, e.clientY];
  const found = hit(field, shown, gap, x, y);
  if (!found) return;
  e.preventDefault();
  field.focus({ preventScroll: true });
  if (clicks < 2 || pressed?.shown !== shown || pressed.value !== value) pressed = { shown, value, ...found };
  const span = ({ at, char }: { at: number; char?: number }): Span => {
    if (clicks < 2) return [at, at];
    if (clicks === 2) return char === undefined ? [at, at] : wordAt(value, char);
    const end = value.indexOf("\n", at);
    return [value.slice(0, at).lastIndexOf("\n") + 1, end < 0 ? value.length : end];
  };
  const back = field.selectionDirection === "backward";
  const from: Span = e.shiftKey ? (back ? [selectionEnd, selectionEnd] : [selectionStart, selectionStart]) : span(pressed);
  const select = (to: Span) => field.setSelectionRange(Math.min(from[0], to[0]), Math.max(from[1], to[1]), to[0] < from[0] ? "backward" : "forward");
  hold(place);
  select(e.shiftKey ? span(found) : from);
  const move = (ev: MouseEvent) => {
    if (!ev.buttons || !shown.isConnected || field.value !== value) return finish();
    if (clicks > 1 && Math.hypot(ev.clientX - x, ev.clientY - y) < 4) return;
    const to = hit(field, shown, gap, ev.clientX, ev.clientY);
    if (to) select(span(to));
  };
  const finish = () => {
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", finish, true);
    hold();
  };
  window.addEventListener("mousemove", move, true);
  window.addEventListener("mouseup", finish, true);
}
