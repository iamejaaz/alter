import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { CI_DOT, CI_LABEL, CLOSED_STYLE } from "./PrChips";

interface Preview {
  pull: boolean;
  title: string;
  state: string;
  isDraft: boolean;
  author: string | null;
  createdAt: string;
  additions: number | null;
  deletions: number | null;
  ci: string;
}

interface Target {
  repo: string;
  number: string;
  pull: boolean;
}

const KEEP_MS = 5 * 60000;
const MAX_KEPT = 50;
const kept = new Map<string, { at: number; answer: Promise<Preview> }>();

function load({ repo, number, pull }: Target) {
  const key = `${repo}#${number}`;
  const old = kept.get(key);
  if (old && Date.now() - old.at < KEEP_MS) return old.answer;
  kept.delete(key);
  if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value!);
  const answer = invoke<Preview>("link_preview", { repo, number, pull });
  const entry = { at: Date.now(), answer };
  kept.set(key, entry);
  answer.catch(() => { if (kept.get(key) === entry) kept.delete(key); });
  return answer;
}

export function githubTarget(href: string): Target | null {
  const match = href.match(/^https?:\/\/(?:www\.)?github\.com\/([\w-]+\/[\w.-]+)\/(pull|issues)\/(\d{1,9})(?:[/?#]|$)/i);
  return match && { repo: match[1], number: match[3], pull: match[2].toLowerCase() === "pull" };
}

function openedAgo(createdAt: string) {
  const seconds = (Date.now() - Date.parse(createdAt)) / 1000;
  if (!Number.isFinite(seconds)) return "";
  const [size, unit] = ([[31536000, "year"], [2592000, "month"], [86400, "day"], [3600, "hour"], [60, "minute"]] as const)
    .find(([size]) => seconds >= size) ?? [60, "minute"];
  return new Intl.RelativeTimeFormat("en", { numeric: "always" }).format(-Math.max(1, Math.floor(seconds / size)), unit);
}

function stateOf({ state, isDraft }: Preview) {
  if (CLOSED_STYLE[state]) return CLOSED_STYLE[state];
  return isDraft ? { ink: "text-[var(--txt-dim)]", label: "Draft" } : { ink: "text-[var(--ok)]", label: "Open" };
}

export default function LinkPreview() {
  const [link, setLink] = useState<{ anchor: HTMLAnchorElement; target: Target; x: number }>();
  const [answer, setAnswer] = useState<Preview | string>();
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer = 0;
    let shown: HTMLAnchorElement | null = null;
    let waiting: { anchor: HTMLAnchorElement; keyboard: boolean } | null = null;
    const close = () => {
      window.clearTimeout(timer);
      shown = waiting = null;
      setLink(undefined);
    };
    const leave = () => {
      window.clearTimeout(timer);
      waiting = null;
      if (shown) timer = window.setTimeout(close, 200);
    };
    const enter = (node: EventTarget | null, x: number, keyboard: boolean) => {
      const anchor = node instanceof Element ? node.closest<HTMLAnchorElement>(".prose-alter a[href], .chat-bubble a[href]") : null;
      const target = anchor && githubTarget(anchor.href);
      if (!anchor || !target) return leave();
      if (anchor === waiting?.anchor) return;
      window.clearTimeout(timer);
      waiting = null;
      if (anchor === shown) return;
      waiting = { anchor, keyboard };
      timer = window.setTimeout(() => {
        waiting = null;
        if (!anchor.isConnected) return close();
        shown = anchor;
        setAnswer(undefined);
        setLink({ anchor, target, x });
      }, 300);
    };
    const over = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      if (card.current?.contains(event.target as Node)) window.clearTimeout(timer);
      else enter(event.target, event.clientX, false);
    };
    const focus = (event: FocusEvent) => {
      const node = event.target as Element;
      if (node.matches(":focus-visible")) enter(node, node.getBoundingClientRect().left, true);
    };
    const scroll = (event: Event) => {
      if (waiting?.keyboard || card.current?.contains(event.target as Node)) return;
      const anchor = shown ?? waiting?.anchor;
      if (anchor && (event.target as Node).contains(anchor)) close();
    };
    const key = (event: KeyboardEvent) => {
      if (/^(Shift|Control|Alt|Meta)$/.test(event.key)) return;
      if (shown && event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      close();
    };
    document.addEventListener("pointerover", over);
    document.documentElement.addEventListener("pointerleave", leave);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", leave);
    document.addEventListener("scroll", scroll, true);
    document.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      document.documentElement.removeEventListener("pointerleave", leave);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", leave);
      document.removeEventListener("scroll", scroll, true);
      document.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, []);
  useEffect(() => {
    if (!link) return;
    let live = true;
    load(link.target).then(found => live && setAnswer(found), error => live && setAnswer(String(error)));
    link.anchor.setAttribute("aria-describedby", "link-preview");
    return () => {
      live = false;
      link.anchor.removeAttribute("aria-describedby");
    };
  }, [link]);
  useLayoutEffect(() => {
    const el = card.current;
    if (!el || !link?.anchor.isConnected) return;
    const rect = link.anchor.getBoundingClientRect();
    const below = innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const under = el.scrollHeight <= below || below >= above;
    el.style.maxHeight = `${under ? below : above}px`;
    el.style.left = `${Math.max(8, Math.min(link.x - 16, innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${under ? rect.bottom + 4 : rect.top - 4 - el.offsetHeight}px`;
  }, [link, answer]);
  if (!link) return null;
  const { repo, number } = link.target;
  const found = typeof answer === "object" ? answer : undefined;
  const state = found && stateOf(found);
  return createPortal(
    <div ref={card} id="link-preview" role="tooltip" aria-live="polite"
      className="fixed z-40 w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-2xl border border-[var(--bd)] bg-[var(--modal)] p-3 text-[length:var(--type-meta)] leading-5 text-[var(--txt-dim)] shadow-xl [overflow-wrap:anywhere]">
      <div>{repo} <span className="tabular-nums">#{number}</span></div>
      {!answer && <div>Loading</div>}
      {typeof answer === "string" && <div>{answer}</div>}
      {found && state && (
        <>
          <div className="mt-0.5 line-clamp-3 text-[length:var(--type-ui)] font-medium leading-[1.45] text-[var(--txt)]">{found.title}</div>
          <div className="mt-1.5">
            <span className={state.ink}>{state.label}</span>
            {" · "}Opened {openedAgo(found.createdAt)}{found.author && ` by ${found.author}`}
          </div>
          {found.pull && (
            <div className="mt-1 flex flex-wrap items-center gap-x-3 tabular-nums">
              <span className="flex items-center gap-1.5">
                <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${CI_DOT[found.ci]}`} />
                {found.ci === "none" ? "No checks" : `CI ${CI_LABEL[found.ci].toLowerCase()}`}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="text-[var(--ok)]">+{found.additions}<span className="sr-only"> lines added,</span></span>
                <span className="text-[var(--danger)]">−{found.deletions}<span className="sr-only"> lines removed</span></span>
              </span>
            </div>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}
