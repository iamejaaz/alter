import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { startColumnDrag } from "./columnDrag";
import { remember } from "./store";

export function useSideWidth(key: string, initial: number, min: number, max: number, edge: "left" | "right" = "right") {
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(key));
    return saved >= min && saved <= max ? saved : initial;
  });
  const clamp = (value: number) => Math.min(max, Math.max(min, value));
  const save = (value: number) => {
    setWidth(value);
    remember(key, String(value));
  };
  const startDrag = (e: PointerEvent<HTMLElement>) => {
    const left = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
    const at = (x: number) => clamp(edge === "left" ? x - left : window.innerWidth - x);
    startColumnDrag(e, x => setWidth(at(x)), x => save(at(x)));
  };
  const separator = {
    role: "separator",
    tabIndex: 0,
    "aria-orientation": "vertical" as const,
    "aria-valuenow": width,
    "aria-valuemin": min,
    "aria-valuemax": max,
    "aria-valuetext": `${width} pixels preferred`,
    title: "Drag to resize. Double-click to reset.",
    onPointerDown: startDrag,
    onDoubleClick: () => save(initial),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const delta = (edge === "left" ? 1 : -1) * (event.shiftKey ? 48 : 16);
      const current = event.currentTarget.parentElement?.offsetWidth ?? width;
      switch (event.key) {
        case "ArrowLeft": save(clamp(current - delta)); break;
        case "ArrowRight": save(clamp(current + delta)); break;
        case "Home": save(min); break;
        case "End": save(max); break;
        case "Enter": save(initial); break;
        default: return;
      }
      event.preventDefault();
    },
  };
  return { width, separator };
}
