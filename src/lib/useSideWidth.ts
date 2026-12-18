import { useState, type PointerEvent } from "react";
import { startColumnDrag } from "./columnDrag";

export function useSideWidth(key: string, initial: number, min: number, max: number, edge: "left" | "right" = "right") {
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(key));
    return saved >= min && saved <= max ? saved : initial;
  });
  const startDrag = (e: PointerEvent<HTMLElement>) => {
    const left = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
    const at = (x: number) => Math.min(max, Math.max(min, edge === "left" ? x - left : window.innerWidth - x));
    startColumnDrag(e, x => setWidth(at(x)), x => localStorage.setItem(key, String(at(x))));
  };
  return { width, startDrag };
}
