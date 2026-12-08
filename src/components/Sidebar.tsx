import { live as reviewLive, verdictLabel } from "./ReviewPanel";
import { useEffect, useRef, useState } from "react";
import { Conversation, IS_MAC, Project, ReviewRun, Routine } from "../lib/store";
import { confirmDialog } from "../lib/confirm";
import Logo from "./Logo";
import { Chevron, IconChevronRight, IconClock, IconFolder, IconPlus, IconSearch, IconSettings } from "./Icons";

export interface BackgroundRun {
  runId: string;
  label: string;
  url?: string;
  kind?: string;
  startedAt: number;
  done: boolean;
  error?: string | null;
  step?: string;
}

interface Props {
  backgroundRuns?: BackgroundRun[];
  onOpenRun?: (runId: string) => void;
  onStopRun?: (runId: string) => void;
  onDismissRun?: (runId?: string) => void;
  conversations: Conversation[];
  activeId: string | null;
  routines: Routine[];
  streamingIds: string[];
  scheduledIds?: string[];
  jobs?: Record<string, { since: number; step?: string }>;
  projects: Project[];
  activeProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  onNewProject: () => void;
  onMoveToProject: (id: string, projectId: string | null) => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onNewIn?: (projectId: string | null, folder?: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onTogglePin: (id: string) => void;
  onToggleMute: (id: string) => void;
  onOpenSettings: () => void;
  onOpenRoutines: () => void;
  onOpenRuns: (routineId: string) => void;
  onOpenPalette?: () => void;
  reviewRuns?: ReviewRun[];
  reviewSelected?: string | null;
  onOpenReviews?: (name: string | null) => void;
  reviewStatus?: string | null;
  onHideReview?: (name: string) => void;
}

const since = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
};

function GroupHeader({
  label,
  title,
  folded,
  onToggle,
  children,
}: {
  label: string;
  title?: string;
  folded: boolean;
  onToggle: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="group flex items-center gap-1.5 px-2 pt-3 pb-1 text-[12px] font-medium leading-4 text-[var(--txt-dim)]">
      <button onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-[var(--txt)]" title={title || label} aria-expanded={!folded}>
        <span className="truncate">{label}</span>
        <span className={`shrink-0 transition-transform [&_svg]:h-3 [&_svg]:w-3 ${folded ? "" : "rotate-90 opacity-0 group-hover:opacity-100"}`} aria-hidden>
          <IconChevronRight />
        </span>
      </button>
      {children}
    </div>
  );
}

export default function Sidebar({
  backgroundRuns = [],
  onOpenRun,
  onStopRun,
  onDismissRun,
  conversations,
  activeId,
  routines,
  streamingIds,
  scheduledIds = [],
  jobs = {},
  projects,
  activeProjectId,
  onSelectProject,
  onNewProject,
  onMoveToProject,
  onSelect,
  onNew,
  onNewIn,
  onDelete,
  onRename,
  onTogglePin,
  onToggleMute,
  onOpenSettings,
  onOpenRoutines,
  onOpenRuns,
  onOpenPalette,
  reviewRuns = [],
  reviewSelected = null,
  onOpenReviews,
  reviewStatus = null,
  onHideReview,
}: Props) {
  const searchRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState("");
  const [, setTick] = useState(0);
  const running = Object.keys(jobs).length > 0 || backgroundRuns.some((run) => !run.done);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [running]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; up: boolean; moving: boolean } | null>(null);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setMenu(null);
      trigger.current?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [menu]);
  const menuItem =
    "flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[13px] transition-colors hover:bg-[var(--panel-2)]";
  const startRename = (c: Conversation) => {
    setEditingId(c.id);
    setDraftTitle(c.title);
  };
  const commitRename = () => {
    if (editingId) {
      const t = draftTitle.trim();
      if (t) onRename(editingId, t);
    }
    setEditingId(null);
  };
  const q = query.trim().toLowerCase();
  const scoped = activeProjectId
    ? conversations.filter((c) => c.projectId === activeProjectId)
    : conversations;
  const visibleText = (m: Conversation["messages"][number]) =>
    m.hidden ? "" : (m.content ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const snippet = (c: Conversation) => {
    for (const m of c.messages) {
      const text = visibleText(m);
      const at = text.toLowerCase().indexOf(q);
      if (at >= 0) return (at > 20 ? "…" : "") + text.slice(Math.max(0, at - 20), at + q.length + 60);
    }
    return "";
  };
  const matched = q
    ? scoped.filter(
        (c) =>
          c.title.toLowerCase().includes(q) ||
          c.messages.some((m) => visibleText(m).toLowerCase().includes(q))
      )
    : scoped;
  const filtered = [...matched].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  // A routine's runs belong under the routine, not loose in Recent — one row per
  // routine instead of one per run. Chats made before `routineId` existed are
  // matched by the "⏱ <name>" title they were given.
  const routineOf = (c: Conversation) =>
    routines.find((r) => (c.routineId ? r.id === c.routineId : c.title === `⏱ ${r.name}`)) ?? null;
  const runsByRoutine = new Map<string, Conversation[]>();
  const loose: Conversation[] = [];
  for (const c of filtered) {
    const r = routineOf(c);
    if (r) runsByRoutine.set(r.id, [...(runsByRoutine.get(r.id) ?? []), c]);
    else loose.push(c);
  }
  const pinned = loose.filter((c) => c.pinned);
  const rest = loose.filter((c) => !c.pinned);
  type Section = { key: string; label: string; items: Conversation[]; projectId?: string | null; folder?: string };
  const groups: Section[] = [];
  const other: Conversation[] = [];
  for (const c of rest) {
    const project = projects.find((p) => p.id === c.projectId) ?? (c.folder ? projects.find((p) => p.folder === c.folder) : undefined);
    const dir = project?.folder ?? c.folder;
    if (!project && !dir) {
      other.push(c);
      continue;
    }
    const key = project ? `p:${project.id}` : `f:${dir}`;
    const g = groups.find((x) => x.key === key);
    if (g) g.items.push(c);
    else
      groups.push({
        key,
        label: project?.name ?? dir!.replace(/\/+$/, "").split("/").pop()!,
        items: [c],
        projectId: project?.id ?? null,
        folder: dir ?? "",
      });
  }
  const flat: Section[] = rest.length ? [{ key: "recent", label: "Recent", items: rest }] : [];
  const grouped: Section[] = [...groups, ...(other.length ? [{ key: "other", label: "Other chats", items: other }] : [])];
  const sections: Section[] = q
    ? [{ key: "results", label: `Results (${filtered.length})`, items: filtered }]
    : [
        ...(pinned.length ? [{ key: "pinned", label: "Pinned", items: pinned }] : []),
        ...(activeProjectId || !groups.length ? flat : grouped),
      ];
  const [collapsed, setCollapsed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("alter.collapsedGroups") || "[]");
    } catch {
      return [];
    }
  });
  const toggleGroup = (key: string) =>
    setCollapsed((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      try {
        localStorage.setItem("alter.collapsedGroups", JSON.stringify(next));
      } catch {}
      return next;
    });
  const renderSection = (s: Section) => {
    const folded = !q && collapsed.includes(s.key);
    return (
      <div key={s.key}>
        {q ? (
          <p role="status" className="px-2 pb-1 pt-3 text-xs font-medium text-[var(--txt-dim)]">{s.label}</p>
        ) : (
          <GroupHeader label={s.label} title={s.folder || s.label} folded={folded} onToggle={() => toggleGroup(s.key)}>
            {s.folder !== undefined && onNewIn && (
              <button
                onClick={() => onNewIn(s.projectId ?? null, s.folder || undefined)}
                className="shrink-0 opacity-0 focus-visible:opacity-100 hover:text-[var(--txt)] group-hover:opacity-100 transition-opacity"
                title={`New chat in ${s.label}`}
                aria-label={`New chat in ${s.label}`}
              >
                <IconPlus />
              </button>
            )}
          </GroupHeader>
        )}
        {!folded && <div className="space-y-0.5">{s.items.map(renderChat)}</div>}
      </div>
    );
  };
  // Every routine shows, even with no run yet, so the sidebar is the routine list.
  const routineRows = routines.map((r) => ({ routine: r, runs: runsByRoutine.get(r.id) ?? [] }));

  const openChat = (id: string) => {
    setQuery("");
    onSelect(id);
  };
  const renderChat = (c: Conversation) => (
    <div
      key={c.id}
      className={`group relative flex min-h-7 items-center rounded-lg px-2 py-0.5 text-[13px] cursor-pointer transition-colors ${
        c.id === activeId
          ? "bg-[var(--panel-2)] text-[var(--txt)]"
          : "text-[var(--txt-dim)] hover:bg-[var(--panel)] hover:text-[var(--txt)]"
      }`}
    >
      {editingId === c.id ? (
        <input
          autoFocus
          aria-label="Chat title"
          value={draftTitle}
          onChange={(e) => setDraftTitle(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setEditingId(null);
            }
          }}
          className="flex-1 min-w-0 bg-transparent border-b border-[var(--bd)] focus:border-zinc-500 text-[var(--txt)] focus:outline-none"
        />
      ) : (
        <button
          className="flex min-h-6 min-w-0 flex-1 items-center rounded-md text-left"
          aria-current={activeId === c.id ? "page" : undefined}
          onClick={() => openChat(c.id)}
          onDoubleClick={() => startRename(c)}
          onKeyDown={(e) => {
            if (e.key === "F2") {
              e.preventDefault();
              startRename(c);
            }
          }}
        >
          {streamingIds.includes(c.id) && (
            <span
              className="mr-2 h-2 w-2 shrink-0 rounded-full bg-indigo-500 motion-safe:animate-pulse"
              title="Running"
            />
          )}
          <span className="min-w-0 flex-1">
            <span title={c.title} className={`block truncate ${c.unread && c.id !== activeId ? "font-medium text-[var(--txt)]" : ""}`}>
              {c.pinned && <span className="mr-1.5 text-[var(--txt-faint)]">★</span>}
              {c.title}
            </span>
            {q && !c.title.toLowerCase().includes(q) && (
              <span className="block truncate pb-0.5 text-[11px] leading-tight text-[var(--txt-faint)]">{snippet(c)}</span>
            )}
            {streamingIds.includes(c.id) && jobs[c.id] && (
              <span className="flex gap-2 pb-1 text-[11px] leading-4 text-[var(--txt-dim)]" title={jobs[c.id].step}>
                <span className="min-w-0 flex-1 truncate">{jobs[c.id].step || "Thinking"}</span>
                <span className="shrink-0 tabular-nums">{since(jobs[c.id].since)}</span>
              </span>
            )}
          </span>
          {scheduledIds.includes(c.id) && (
            <span className="ml-1 shrink-0 scale-75 text-[var(--txt-faint)]" title="Has a message scheduled to send later">
              <IconClock />
            </span>
          )}
          {c.unread && c.id !== activeId && !streamingIds.includes(c.id) && (
            <span className="ml-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--txt)]" title="New reply" />
          )}
        </button>
      )}
      <button
        onClick={(e) => {
          e.stopPropagation();
          trigger.current = e.currentTarget;
          const r = e.currentTarget.getBoundingClientRect();
          const up = r.top > window.innerHeight - r.bottom;
          setMenu((cur) =>
            cur?.id === c.id ? null : { id: c.id, x: r.right, y: up ? window.innerHeight - r.top + 4 : r.bottom + 4, up, moving: false }
          );
        }}
        className={`ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] transition-opacity ${
          menu?.id === c.id || activeId === c.id ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        }`}
        title="More"
        aria-expanded={menu?.id === c.id}
        aria-label={`More actions for ${c.title}`}
      >
        <span aria-hidden="true" className="pb-1 font-semibold tracking-wider">…</span>
      </button>
      {menu?.id === c.id && (
        <>
          <div className="fixed inset-0 z-30" onClick={(e) => { e.stopPropagation(); setMenu(null); }} />
          <div
            ref={menuRef}
            role="group"
            aria-label={menu.moving ? "Move to project" : "Chat actions"}
            onKeyDown={(e) => {
              if (e.key === "Tab") {
                setMenu(null);
                trigger.current?.focus();
                return;
              }
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              buttons[(index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
            }}
            className="fixed z-40 w-48 overflow-y-auto -translate-x-full rounded-lg border border-[var(--bd)] bg-[var(--modal)] py-1 shadow-2xl"
            style={{ left: menu.x, [menu.up ? "bottom" : "top"]: menu.y, maxHeight: `calc(100vh - ${menu.y + 8}px)` }}
            onClick={(e) => e.stopPropagation()}
          >
            {menu.moving ? (
              <>
                <button onClick={() => setMenu({ ...menu, moving: false })} className={`${menuItem} text-[var(--txt-dim)]`}>
                  ‹ Move to project
                </button>
                <div className="my-1 border-t border-[var(--bd-soft)]" />
                {[{ id: null as string | null, name: "No project" }, ...projects].map((p) => (
                  <button
                    key={p.id ?? "none"}
                    onClick={() => { onMoveToProject(c.id, p.id); setMenu(null); }}
                    className={`${menuItem} ${(c.projectId ?? null) === p.id ? "text-[var(--txt)]" : "text-[var(--txt-dim)]"}`}
                  >
                    <span className="truncate">{p.name}</span>
                    {(c.projectId ?? null) === p.id && <span className="text-[var(--txt-faint)]">✓</span>}
                  </button>
                ))}
              </>
            ) : (
              <>
                <button onClick={() => { onTogglePin(c.id); setMenu(null); }} className={`${menuItem} text-[var(--txt)]`}>
                  {c.pinned ? "Unpin" : "Pin"}
                </button>
                <button onClick={() => { startRename(c); setMenu(null); }} className={`${menuItem} text-[var(--txt)]`}>
                  Rename
                </button>
                <button onClick={() => { onToggleMute(c.id); setMenu(null); }} className={`${menuItem} text-[var(--txt)]`}>
                  {c.muted ? "Unmute notifications" : "Mute notifications"}
                </button>
                <div className="my-1 border-t border-[var(--bd-soft)]" />
                <button onClick={() => setMenu({ ...menu, moving: true })} className={`${menuItem} text-[var(--txt)]`}>
                  Move to project
                  <span className="text-[var(--txt-faint)]">›</span>
                </button>
                <div className="my-1 border-t border-[var(--bd-soft)]" />
                <button
                  onClick={async () => {
                    setMenu(null);
                    if (await confirmDialog(`Delete "${c.title}"? This can't be undone.`, { destructive: true, confirmLabel: "Delete" })) onDelete(c.id);
                  }}
                  className={`${menuItem} text-red-400`}
                >
                  Delete
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );

  return (
    <aside aria-label="Chat sidebar" className="w-64 max-[800px]:w-56 shrink-0 flex flex-col border-r border-[var(--bd-soft)] bg-[var(--sidebar)]">
      <div data-tauri-drag-region className="h-12 flex items-end px-4 pb-1 pl-20">
        <div className="flex items-center gap-2 pointer-events-none">
          <Logo size={18} />
          <span className="text-base font-semibold tracking-tight text-[var(--txt)]">Alter</span>
        </div>
      </div>

      <div className="flex flex-col gap-1.5 px-3 pt-2">
        <button
          onClick={() => { setQuery(""); onNew(); }}
          className="flex h-8 w-full items-center gap-2 rounded-lg bg-[var(--panel-2)] px-2 text-[13px] font-medium text-[var(--txt)] transition-colors hover:bg-[var(--bd)]"
        >
          <IconPlus />
          New chat
          <kbd aria-hidden="true" className="ml-auto font-sans text-xs font-normal text-[var(--txt-dim)]">{IS_MAC ? "⌘N" : "Ctrl+N"}</kbd>
        </button>
        <div className="relative">
          <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--txt-faint)]">
            <IconSearch />
          </span>
          <input
            ref={searchRef}
            aria-label="Search chats"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" && q && filtered.length) {
                e.preventDefault();
                openChat(filtered[0].id);
              }
              if (e.key === "Escape" && query) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }
            }}
            placeholder="Search chats…"
            className="h-7 w-full rounded-lg bg-[var(--panel)] border border-[var(--bd)] pl-8 pr-7 text-[13px] text-[var(--txt)] placeholder:text-[var(--txt-faint)] focus:outline-none focus:border-[var(--txt-faint)]"
          />
          {query && (
            <button
              onClick={() => { setQuery(""); searchRef.current?.focus(); }}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 px-1 text-[var(--txt-faint)] hover:text-[var(--txt)]"
              title="Clear search"
              aria-label="Clear search"
            >
              ×
            </button>
          )}
        </div>
        <div className="relative mt-1 border-b border-[var(--bd-soft)] pb-1.5">
          <div className="relative">
            <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--txt-dim)] [&_svg]:h-4 [&_svg]:w-4"><IconFolder /></span>
            <select
              value={activeProjectId ?? ""}
              onChange={(e) => {
                setQuery("");
                if (e.target.value === "__new__") onNewProject();
                else onSelectProject(e.target.value || null);
              }}
              className="h-7 w-full cursor-pointer appearance-none truncate rounded-md pl-8 pr-6 text-[13px] font-medium text-[var(--txt)] bg-transparent hover:bg-[var(--panel-2)]"
              title="Project"
            >
              <option value="">All chats</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id} className="bg-[var(--modal)]">
                  {p.name}
                </option>
              ))}
              <option value="__new__" className="bg-[var(--modal)]">＋ New project…</option>
            </select>
            <Chevron />
          </div>
        </div>
      </div>

      <nav aria-label="Chats" className="flex-1 overflow-y-auto px-2 pb-4">
        {!q && backgroundRuns.length > 0 && (
          <div>
            <div className="group flex items-center px-2 pt-3 pb-1 text-[12px] font-medium leading-4 text-[var(--txt-dim)]">
              <span className="flex-1">
                {backgroundRuns.some((r) => !r.done) ? `Running now · ${backgroundRuns.filter((r) => !r.done).length}` : "Recent runs"}
              </span>
              {backgroundRuns.some((r) => r.done) && (
                <button onClick={() => onDismissRun?.()} className="opacity-0 hover:text-[var(--txt)] group-hover:opacity-100 focus-visible:opacity-100">
                  Clear
                </button>
              )}
            </div>
            <div className="space-y-0.5">
              {backgroundRuns.map((r) => (
                <div
                  key={r.runId}
                  className="group flex min-h-7 items-center gap-2 rounded-lg px-2 py-1 text-[13px] cursor-pointer text-[var(--txt-dim)] hover:bg-[var(--panel)] hover:text-[var(--txt)]"
                  title={r.error || r.step || r.label}
                >
                  <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => onOpenRun?.(r.runId)}>
                    <span className="flex w-2 shrink-0 justify-center">
                      {!r.done ? (
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--txt-dim)] animate-pulse" />
                      ) : (
                        <span className={`text-[10px] ${r.error ? "text-red-400" : "text-[var(--txt-faint)]"}`}>{r.error ? "✕" : "✓"}</span>
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate ${r.done ? "" : "text-[var(--txt)]"}`}>{r.label}</span>
                      {!r.done && <span className="block truncate text-[11px] text-[var(--txt-faint)]">{r.step || "Starting"}</span>}
                    </span>
                    <span className="shrink-0 text-[11px] tabular-nums text-[var(--txt-faint)] group-hover:hidden">{since(r.startedAt)}</span>
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (r.done) onDismissRun?.(r.runId);
                      else onStopRun?.(r.runId);
                    }}
                    className="shrink-0 text-[11px] text-[var(--txt-faint)] opacity-0 hover:text-[var(--txt)] group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    {r.done ? "Remove" : "Stop"}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
        {sections.filter((s) => s.key === "pinned").map(renderSection)}
        {!q && routineRows.length > 0 && (
          <div>
            <GroupHeader label="Routines" folded={collapsed.includes("routines")} onToggle={() => toggleGroup("routines")} />
            {!collapsed.includes("routines") && <div className="space-y-0.5">
              {routineRows.map(({ routine, runs }) => {
                const activeHere = runs.some((x) => x.id === activeId);
                const running = runs.some((x) => streamingIds.includes(x.id));
                return (
                  <button
                    key={routine.id}
                    className={`group flex h-7 w-full items-center rounded-lg px-2 text-left text-[13px] cursor-pointer transition-colors ${
                      activeHere
                        ? "bg-[var(--panel-2)] text-[var(--txt)]"
                        : "text-[var(--txt-dim)] hover:bg-[var(--panel)] hover:text-[var(--txt)]"
                    }`}
                    onClick={() => onOpenRuns(routine.id)}
                    title={`${runs.length ? `${runs.length} run${runs.length > 1 ? "s" : ""}` : "No runs yet"}${routine.enabled ? "" : " · paused"}`}
                  >
                    {/* A dot means running, nothing else — a permanent one would read
                        as "this is going" on a routine that is merely scheduled. */}
                    {running && <span className="mr-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--txt-dim)] animate-pulse" />}
                    <span className={`flex-1 truncate ${routine.enabled ? "" : "opacity-50"}`}>{routine.name}</span>
                    {runs.length > 0 && (
                      <span className="ml-1.5 text-[10px] text-[var(--txt-faint)]">{runs.length}</span>
                    )}
                  </button>
                );
              })}
            </div>}
          </div>
        )}
        {!q && (reviewRuns.length > 0 || reviewStatus) && (
          <div>
            <GroupHeader label="PR reviews" folded={collapsed.includes("reviews")} onToggle={() => toggleGroup("reviews")}>
              <button
                onClick={() => onOpenReviews?.(null)}
                className="shrink-0 opacity-0 focus-visible:opacity-100 hover:text-[var(--txt)] group-hover:opacity-100 transition-opacity"
                title="All server reviews"
              >
                All
              </button>
            </GroupHeader>
            {!collapsed.includes("reviews") && <div className="space-y-0.5">
              {!reviewRuns.length && (
                <button onClick={() => onOpenReviews?.(null)} className="cursor-pointer truncate px-2 text-[12px] text-[var(--txt-faint)]">
                  {reviewStatus}
                </button>
              )}
              {reviewRuns.slice(0, 5).map((r) => (
                <div
                  key={r.name}
                  title={r.title}
                  className={`group flex h-7 w-full items-center rounded-lg px-2 text-left text-[13px] cursor-pointer transition-colors ${
                    reviewSelected === r.name
                      ? "bg-[var(--panel-2)] text-[var(--txt)]"
                      : "text-[var(--txt-dim)] hover:bg-[var(--panel)] hover:text-[var(--txt)]"
                  }`}
                >
                  <button className="flex min-w-0 flex-1 items-center text-left" onClick={() => onOpenReviews?.(r.name)}>
                    {reviewLive(r) && <span className="mr-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--txt-dim)] animate-pulse" />}
                    <span className="flex-1 truncate">
                      #{r.pr} {r.title}
                    </span>
                    <span className={`ml-1.5 shrink-0 text-[11px] text-[var(--txt-dim)] ${!reviewLive(r) && onHideReview ? "group-hover:hidden group-focus-within:hidden" : ""}`}>{reviewLive(r) ? r.status : verdictLabel(r.verdict) || r.status}</span>
                  </button>
                  {!reviewLive(r) && onHideReview && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onHideReview(r.name);
                      }}
                      className="ml-1.5 hidden shrink-0 text-[11px] text-[var(--txt-dim)] hover:text-[var(--txt)] group-hover:block group-focus-within:block"
                      title="Remove from the list"
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>}
          </div>
        )}
        {sections.filter((s) => s.key !== "pinned").map(renderSection)}
        {conversations.length === 0 && <p className="px-2 py-6 text-center text-xs text-[var(--txt-faint)]">No chats yet</p>}
        {conversations.length > 0 && filtered.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-[var(--txt-faint)]">{q ? "No chats match" : "No chats here yet"}</p>
        )}
      </nav>

      <div className="border-t border-[var(--bd-soft)] px-2 py-2">
        <div className="space-y-0.5">
          {[
            { label: "Routines", icon: <IconClock />, run: onOpenRoutines },
            { label: "Settings", icon: <IconSettings />, run: onOpenSettings },
          ].map((it) => (
            <button
              key={it.label}
              onClick={it.run}
              className="flex h-7 w-full items-center gap-2 rounded-lg px-2 text-[13px] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] transition-colors"
            >
              <span className="text-[var(--txt-faint)]">{it.icon}</span>
              {it.label}
            </button>
          ))}
        </div>
        {onOpenPalette && (
          <button
            onClick={onOpenPalette}
            className="mt-1 flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] transition-colors"
          >
            <span>Command palette</span>
            <kbd className="rounded border border-[var(--bd)] px-1 font-sans text-[10px]">{IS_MAC ? "⌘K" : "Ctrl+K"}</kbd>
          </button>
        )}
      </div>
    </aside>
  );
}
