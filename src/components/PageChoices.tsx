import { useLayoutEffect, useRef } from "react";
import "../../extension/choice.js";
import "../../extension/choice.css";

export interface Choices {
  x: number;
  y: number;
  width: number;
  height: number;
  value: string;
  options: { value: string; label: string; disabled?: boolean; heading?: boolean }[];
}

export default function PageChoices({ list, page: [width, height], onPick, onClose }: { list: Choices; page: number[]; onPick: (value: string) => void; onClose: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const latest = useRef({ onPick, onClose });
  useLayoutEffect(() => { latest.current = { onPick, onClose }; });
  useLayoutEffect(() => {
    const field = trigger.current!;
    const detach = attachAlterChoice(field, () => list, value => latest.current.onPick(value));
    field.click();
    const closed = new MutationObserver(() => { if (field.getAttribute("aria-expanded") === "false") latest.current.onClose(); });
    closed.observe(field, { attributeFilter: ["aria-expanded"] });
    return () => {
      closed.disconnect();
      detach();
    };
  }, [list]);
  const share = (part: number, whole: number) => `${(part / whole) * 100}%`;
  return (
    <span className="contents" onKeyDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <button ref={trigger} type="button" aria-label="Options of this list" className="absolute opacity-0"
        style={{ left: share(list.x, width), top: share(list.y, height), width: share(list.width, width), height: share(list.height, height) }} />
    </span>
  );
}
