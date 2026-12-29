import { Fragment, useLayoutEffect, useRef } from "react";

const LINK = /(https?:\/\/[^\s<>"'`]+)/i;

function linkEnd(url: string) {
  let end = url.replace(/[.,;:!?*_]+$/, "");
  while (end.endsWith(")") && end.split(")").length > end.split("(").length) end = end.slice(0, -1).replace(/[.,;:!?*_]+$/, "");
  return end;
}

export function LinkedText({ text }: { text: string }) {
  return <>{text.split(LINK).map((part, i) => {
    if (i % 2 === 0) return part;
    const url = linkEnd(part);
    return <Fragment key={i}><a href={url} className="underline underline-offset-2">{url}</a>{part.slice(url.length)}</Fragment>;
  })}</>;
}

export default function FoldedText({ text }: { text: string }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = root.current!.firstElementChild as HTMLElement;
    const short = text.length < 250 && text.split("\n", 12).length < 12;
    root.current!.toggleAttribute("data-long", !short && body.scrollHeight > 420);
  }, [text]);
  return (
    <div ref={root} className="folded-text">
      <div><LinkedText text={text} /></div>
      <button type="button" aria-expanded="false" onClick={(e) => {
        const open = root.current!.toggleAttribute("data-open");
        e.currentTarget.setAttribute("aria-expanded", String(open));
        e.currentTarget.textContent = open ? "Show less" : "Show more";
      }}>Show more</button>
    </div>
  );
}
