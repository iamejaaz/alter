import { type ReactNode, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { composing } from "../lib/escape";
import { fold, hasWords } from "../lib/chatSearch";
import type { Conversation } from "../lib/store";
import { lastUsed } from "../lib/tidyChats";
import { IconClock, IconClose, IconCommand, IconComment, IconFolder } from "./Icons";

export interface Command {
  id: string;
  label: string;
  hint?: string;
  section: string;
  detail?: string;
  kind?: "chat" | "project" | "routine" | "action";
  dot?: boolean;
  icon?: ReactNode;
  extra?: boolean;
  typedOnly?: boolean;
  at?: number;
  run: () => void;
}

const TABS = [["all", "All"], ["chat", "Chats"], ["project", "Projects"], ["routine", "Routines"], ["action", "Actions"]] as const;
const ICONS = { chat: <IconComment />, project: <IconFolder />, routine: <IconClock />, action: <IconCommand /> };
const Key = ({ children }: { children: string }) => <kbd className="ml-1.5 inline-flex h-[1.125rem] min-w-[1.125rem] items-center justify-center rounded border border-[var(--bd)] px-1 align-middle font-sans text-[0.6875rem] leading-none">{children}</kbd>;

const PAGE = 100;

interface Props {
  commands: Command[];
  chatsOnly?: boolean;
  text?: string;
  title?: string;
  chats: Conversation[];
  findInside: (chat: Conversation, query: string) => Command | undefined;
  onAll: (text: string) => void;
  onClose: () => void;
  onRun: () => void;
}

export default function CommandPalette({ commands, onClose, onRun, onAll, chatsOnly, text = "", title = chatsOnly ? "Search chats" : "Command palette", chats, findInside }: Props) {
  const [query, setQuery] = useState(text);
  const [idx, setIdx] = useState(0);
  const [most, setMost] = useState(PAGE);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("all");
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const q = query.trim().toLowerCase();
  const [inside, setInside] = useState<{ q: string; hits: Command[] }>({ q: "", hits: [] });
  const ordered = useMemo(() => !chatsOnly || !q ? [] : chats.map((chat) => ({ chat, used: lastUsed(chat) }))
    .sort((a, b) => Number(!!a.chat.archived) - Number(!!b.chat.archived) || b.used - a.used).map((x) => x.chat), [chatsOnly, q]);
  const searching = !!chatsOnly && !!q && inside.q !== q;
  useEffect(() => {
    if (!chatsOnly || !q) return setInside({ q: "", hits: [] });
    const hits: Command[] = [];
    let next = 0;
    const search = () => {
      const pause = performance.now() + 8;
      while (next < ordered.length && performance.now() < pause) {
        const hit = findInside(ordered[next++], q);
        if (hit) hits.push(hit);
      }
      if (next < ordered.length) timer = setTimeout(search);
      else startTransition(() => setInside({ q, hits }));
    };
    let timer = setTimeout(search, 150);
    return () => clearTimeout(timer);
  }, [chatsOnly, q]);
  const filtered = useMemo(() => {
    const shown = tab === "all" ? commands : commands.filter((c) => c.kind === tab);
    if (!q) return shown.filter((c) => !c.typedOnly && (tab !== "all" || !c.extra));
    const hits = shown.filter((c) => hasWords([c.label, c.detail, c.hint].filter(Boolean).join(" "), q));
    const best = hits.find((c) => fold(c.label).trim() === fold(q));
    const found = [...(best ? [{ ...best, section: "Best match" }] : []), ...hits.filter((c) => c !== best), ...(inside.q === q && (tab === "all" || tab === "chat") ? inside.hits.filter((c) => !hasWords(c.label, q)) : [])];
    if (!chatsOnly || searching || found.length || (tab !== "all" && tab !== "action")) return found;
    return [{ id: "all", label: `Search all commands for "${query.trim()}"`, kind: "action" as const, section: "Actions", run: () => onAll(query.trim()) }];
  }, [commands, q, inside, tab]);

  const picked = useRef({ q, tab, id: filtered[0]?.id });
  useLayoutEffect(() => {
    const same = picked.current.q === q && picked.current.tab === tab;
    const at = same ? filtered.findIndex((c) => c.id === picked.current.id) : 0;
    const next = at >= 0 ? at : Math.max(0, Math.min(idx, filtered.length - 1));
    picked.current = { q, tab, id: filtered[next]?.id };
    setIdx(next);
    if (!same) setMost(PAGE);
  }, [filtered, q, tab]);
  useLayoutEffect(() => { picked.current.id = filtered[idx]?.id; }, [idx]);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [idx]);

  const drawn = Math.max(most, idx + PAGE / 2);

  const run = (c?: Command) => {
    if (!c) return;
    onRun();
    onClose();
    c.run();
  };

  const move = (by: number) => setTab((now) => TABS[(TABS.findIndex(([id]) => id === now) + by + TABS.length) % TABS.length][0]);

  let lastSection = "";

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/50 px-4 pt-[12vh]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        data-palette
        aria-label={title}
        onKeyDown={(e) => {
          if (composing(e.nativeEvent)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Tab") {
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("input, button"));
            const i = items.indexOf(document.activeElement as HTMLElement);
            items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
          }
        }}
        className={`flex max-h-[76vh] w-full ${chatsOnly ? "max-w-2xl" : "max-w-lg"} flex-col overflow-hidden rounded-2xl border border-[var(--bd)] bg-[var(--modal)] shadow-2xl shadow-black/40`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center pr-2">
        <input
          ref={input}
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (composing(e.nativeEvent)) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setIdx((i) => Math.max(0, Math.min(i + 1, filtered.length - 1)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setIdx((i) => Math.max(i - 1, 0));
            } else if (chatsOnly && !query && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
              e.preventDefault();
              move(e.key === "ArrowLeft" ? -1 : 1);
            } else if (e.key === "Enter") {
              e.preventDefault();
              let pick: Command | undefined = filtered[idx];
              if (searching && !idx && (tab === "all" || tab === "chat") && (!pick || pick.section === "Messages")) {
                pick = undefined;
                for (const chat of ordered) {
                  const found = findInside(chat, q);
                  if (found) { pick = found; break; }
                }
              }
              run(pick);
            }
          }}
          aria-label={title}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={filtered[idx] ? `palette-${idx}` : undefined}
          placeholder={chatsOnly ? "Search…" : title === "Command palette" ? "Search chats, models, actions…" : `${title}…`}
          className="min-w-0 flex-1 bg-transparent px-4 py-3 text-sm text-[var(--txt)] placeholder:text-[var(--txt-faint)] focus:outline-none"
        />
          <button type="button" aria-label="Close" onClick={onClose} className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"><IconClose /></button>
        </div>
        {chatsOnly && (
          <div role="group" aria-label="Show" className="flex shrink-0 flex-wrap gap-1 px-3 pb-2.5">
            {TABS.map(([id, label]) => (
              <button key={id} type="button" aria-pressed={tab === id} onClick={() => { setTab(id); input.current?.focus(); }}
                className={`h-7 rounded-md px-2.5 text-[0.8125rem] ${tab === id ? "bg-[var(--panel-2)] text-[var(--txt)]" : "text-[var(--txt-dim)] hover:text-[var(--txt)]"}`}>{label}</button>
            ))}
          </div>
        )}
        <div ref={listRef} onScroll={({ currentTarget: box }) => { if (drawn < filtered.length && box.scrollTop + box.clientHeight * 2 > box.scrollHeight) setMost(drawn + PAGE); }} className={`min-h-0 overflow-y-auto overscroll-contain border-t border-[var(--bd-soft)] py-1.5 ${chatsOnly ? "h-[26rem]" : "max-h-80"}`}>
          <div role="status">
            {(filtered.length === 0 || filtered[0].id === "all") && (
              <p className="px-4 py-6 text-center text-sm text-[var(--txt-faint)]">{searching ? "Searching messages…" : "No matches."}</p>
            )}
          </div>
          <div id="palette-list" role="listbox" aria-label="Results">
            {filtered.slice(0, drawn).map((c, i) => {
              const header = c.section !== lastSection ? c.section : null;
              lastSection = c.section;
              return (
                <div key={c.id} role="presentation">
                  {header && (
                    <p role="presentation" className="px-4 pb-1 pt-2 text-xs font-medium text-[var(--txt-faint)]">
                      {header}
                    </p>
                  )}
                  <button
                    id={`palette-${i}`}
                    role="option"
                    aria-selected={i === idx}
                    data-active={i === idx}
                    onFocus={() => setIdx(i)}
                    onMouseMove={() => setIdx(i)}
                    onClick={() => run(c)}
                    className={`mx-2 flex w-[calc(100%-1rem)] items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm transition-colors ${
                      i === idx ? "bg-[var(--panel-2)] text-[var(--txt)]" : chatsOnly ? "text-[var(--txt)]" : "text-[var(--txt-dim)]"
                    }`}
                  >
                    {c.kind && (
                      <span aria-hidden className="relative grid h-4 w-4 shrink-0 place-items-center text-[var(--txt-dim)]">
                        {c.icon ?? ICONS[c.kind]}
                        {c.dot && <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-[var(--txt)]" />}
                      </span>
                    )}
                    <span dir="auto" className="min-w-0 flex-1 truncate">{c.label}{(c.at || c.detail) && <span className={i === idx ? "text-[var(--selected-dim)]" : "text-[var(--txt-dim)]"}> · {[c.at && new Date(c.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" }), c.detail].filter(Boolean).join(" · ")}</span>}</span>
                    {c.hint && <span className={`${c.section === "Messages" ? "max-w-[65%]" : "max-w-[45%]"} shrink-0 truncate text-[0.8125rem] ${i === idx ? "text-[var(--selected-dim)]" : "text-[var(--txt-faint)]"}`}>{c.hint}</span>}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-4 gap-y-1 border-t border-[var(--bd-soft)] px-4 py-2 text-xs text-[var(--txt-dim)]">
          <span role="status" className="mr-auto">{searching && filtered.length > 0 && "Searching messages…"}</span>
          <span>Navigate<Key>↑</Key><Key>↓</Key></span>{chatsOnly && !query && <span>Change type<Key>←</Key><Key>→</Key></span>}<span>Open<Key>↵</Key></span><span>Close<Key>Esc</Key></span>
        </div>
      </div>
    </div>
  );
}
