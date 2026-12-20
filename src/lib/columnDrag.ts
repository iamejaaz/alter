import type { PointerEvent as ReactPointerEvent } from "react";

export function startColumnDrag(e: ReactPointerEvent<HTMLElement>, move: (x: number) => void, end: (x: number) => void) {
  if (e.button !== 0 || !e.isPrimary) return;
  e.preventDefault();
  const el = e.currentTarget;
  const id = e.pointerId;
  el.setPointerCapture(id);
  window.getSelection()?.removeAllRanges();
  const body = document.body.style;
  const before = { cursor: body.cursor, select: body.userSelect, webkit: body.webkitUserSelect };
  body.cursor = "col-resize";
  body.userSelect = "none";
  body.webkitUserSelect = "none";
  const initialX = e.clientX;
  let x = initialX;
  let applied = false;
  let frame = 0;
  let done = false;
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    x = ev.clientX;
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; applied = true; move(x); });
  };
  const finish = (ev: PointerEvent) => {
    if (ev.pointerId !== id || done) return;
    done = true;
    cancelAnimationFrame(frame);
    el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerup", finish);
    el.removeEventListener("pointercancel", finish);
    el.removeEventListener("lostpointercapture", finish);
    body.cursor = before.cursor;
    body.userSelect = before.select;
    body.webkitUserSelect = before.webkit;
    if (ev.type === "pointerup") x = ev.clientX;
    if (!applied && x === initialX) return;
    move(x);
    end(x);
  };
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", finish);
  el.addEventListener("pointercancel", finish);
  el.addEventListener("lostpointercapture", finish);
}
