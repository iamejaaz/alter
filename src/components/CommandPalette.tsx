import { startTransition, useEffect, useMemo, useRef, useState } from "react";
import { hasWords } from "../lib/chatSearch";
import type { Conversation } from "../lib/store";

export interface Command {
  id: string;
  label: string;
  hint?: string;
  section: string;
  run: () => void;
}

interface Props {
  commands: Command[];
  chatsOnly?: boolean;
  title?: string;
  chats: Conversation[];
  findInside: (chat: Conversation, query: string) => Command | undefined;
  onClose: () => void;
}

export default function CommandPalette({ commands, onClose, chatsOnly, title = chatsOnly ? "Search chats" : "Command palette", chats, findInside }: Props) {
  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const q = query.trim().toLowerCase();
  const [inside, setInside] = useState<{ q: string; hits: Command[] }>({ q: "", hits: [] });
  const searching = !!chatsOnly && !!q && inside.q !== q;
  useEffect(() => {
    if (!chatsOnly || !q) return setInside({ q: "", hits: [] });
    const hits: Command[] = [];
    let next = 0;
    const search = () => {
      const pause = performance.now() + 8;
      while (next < chats.length && performance.now() < pause) {
        const hit = findInside(chats[next++], q);
        if (hit) hits.push(hit);
      }
      if (next < chats.length) timer = setTimeout(search);
      else startTransition(() => setInside({ q, hits }));
    };
    let timer = setTimeout(search, 150);
    return () => clearTimeout(timer);
  }, [chatsOnly, q]);
  const filtered = useMemo(() => {
    if (!q) return commands;
    const hits = commands.filter((c) => hasWords(c.label + " " + (c.hint ?? ""), q));
    const best = hits.find((c) => c.label.trim().toLowerCase() === q);
    return [...(best ? [{ ...best, section: "Best match" }] : []), ...hits.filter((c) => c !== best), ...inside.hits.filter((c) => !hasWords(c.label, q))];
  }, [commands, q, inside]);

  useEffect(() => setIdx(0), [q]);
  useEffect(() => setIdx((i) => Math.max(0, Math.min(i, filtered.length - 1))), [filtered]);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [idx]);

  const run = (c?: Command) => {
    if (!c) return;
    onClose();
    c.run();
  };

  let lastSection = "";

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/50 pt-[12vh]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        data-palette
        aria-label={title}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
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
        className="flex max-h-[76vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--bd)] bg-[var(--modal)] shadow-2xl shadow-black/40"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setIdx((i) => Math.max(0, Math.min(i + 1, filtered.length - 1)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setIdx((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              let pick: Command | undefined = filtered[idx];
              if (searching && !idx && (!pick || pick.section === "Messages")) {
                pick = undefined;
                for (const chat of chats) if ((pick = findInside(chat, q))) break;
              }
              run(pick);
            }
          }}
          aria-label={title}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={filtered[idx] ? `palette-${idx}` : undefined}
          placeholder={title === "Command palette" ? "Search chats, models, actions…" : `${title}…`}
          className="w-full shrink-0 border-b border-[var(--bd-soft)] bg-transparent px-4 py-3 text-sm text-[var(--txt)] placeholder:text-[var(--txt-faint)] focus:outline-none"
        />
        <div ref={listRef} className={`min-h-0 overflow-y-auto overscroll-contain py-1 ${chatsOnly ? "h-80" : "max-h-80"}`}>
          <div role="status">
            {filtered.length === 0 && (
              <p className="px-4 py-6 text-center text-sm text-[var(--txt-faint)]">{searching ? "Searching messages…" : "No matches."}</p>
            )}
          </div>
          <div id="palette-list" role="listbox" aria-label="Results">
            {filtered.map((c, i) => {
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
                    className={`flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm transition-colors ${
                      i === idx ? "bg-[var(--panel-2)] text-[var(--txt)]" : "text-[var(--txt-dim)]"
                    }`}
                  >
                    <span className="truncate">{c.label}</span>
                    {c.hint && <span className={`max-w-[45%] shrink-0 truncate text-[0.8125rem] ${i === idx ? "text-[var(--selected-dim)]" : "text-[var(--txt-faint)]"}`}>{c.hint}</span>}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-4 gap-y-1 border-t border-[var(--bd-soft)] px-4 py-2 text-xs text-[var(--txt-dim)]">
          <span>↑ ↓ Navigate</span><span>↵ Open</span><span>Esc Close</span>
        </div>
      </div>
    </div>
  );
}
