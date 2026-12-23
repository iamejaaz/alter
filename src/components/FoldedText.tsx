import { useLayoutEffect, useRef } from "react";

export default function FoldedText({ text }: { text: string }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = root.current!.firstElementChild as HTMLElement;
    root.current!.toggleAttribute("data-long", body.scrollHeight > 420);
  }, [text]);
  return (
    <div ref={root} className="folded-text">
      <div>{text}</div>
      <button type="button" aria-expanded="false" onClick={(e) => {
        const open = root.current!.toggleAttribute("data-open");
        e.currentTarget.setAttribute("aria-expanded", String(open));
        e.currentTarget.textContent = open ? "Show less" : "Show more";
      }}>Show more</button>
    </div>
  );
}
