import { useEffect, useRef, useState } from "react";
import { Conversation, IS_MAC, Project, Routine, routineLabels } from "../lib/store";
import { projectLabel, sidebarProject } from "../lib/chatProject";
import { confirmDialog } from "../lib/confirm";
import type { ToolAsk } from "../lib/api";
import { useSideWidth } from "../lib/useSideWidth";
import Logo from "./Logo";
import SelectField from "./SelectField";
import { IconBellOff, IconCheck, IconClose, IconChevronRight, IconClock, IconFolder, IconFolderOpen, IconPlus, IconSearch } from "./Icons";

interface Props {
  hidden: boolean;
  conversations: Conversation[];
  activeId: string | null;
  newChatKey?: number;
  searchFor?: { text: string };
  routines: Routine[];
  streamingIds: string[];
  scheduledIds?: string[];
  asks: Record<string, ToolAsk[]>;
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
  onSnooze: (id: string, until?: number) => void;
  onTogglePin: (id: string) => void;
  onToggleMute: (id: string) => void;
  onOpenRuns: (routineId: string) => void;
}

const since = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
};

function GroupHeader({
  label,
  title,
  folded,
  isProject = false,
  running,
  needsInput,
  unread = 0,
  onToggle,
  children,
}: {
  label: string;
  title?: string;
  folded: boolean;
  isProject?: boolean;
  running?: boolean;
  needsInput?: boolean;
  unread?: number;
  onToggle: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="chat-group group flex items-center gap-1.5 font-medium leading-5 text-[var(--txt-dim)]">
      <button onClick={onToggle} className="flex min-h-6 min-w-0 flex-1 items-center gap-1 text-left hover:text-[var(--txt)]" title={title || label} aria-expanded={!folded}>
        {isProject && (
          <span className="mr-1 flex w-4 shrink-0 justify-center [&_svg]:h-4 [&_svg]:w-4" aria-hidden>
            {folded ? <IconFolder /> : <IconFolderOpen />}
          </span>
        )}
        <span className="truncate">{label}</span>
        {folded && needsInput ? <span className="shrink-0 text-xs font-medium text-[var(--txt)]">Needs input</span> : folded && running ? <span className="ml-1 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500" role="img" aria-label="Running" />
          : folded && unread > 0 && <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--txt)]" title={`${unread} new ${unread === 1 ? "reply" : "replies"}`}>{unread} new</span>}
        <span className={`shrink-0 transition-transform [&_svg]:h-3 [&_svg]:w-3 ${folded ? "" : "rotate-90 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"}`} aria-hidden>
          <IconChevronRight />
        </span>
      </button>
      {children}
    </div>
  );
}

export default function Sidebar({
  hidden,
  conversations,
  activeId,
  newChatKey,
  searchFor,
  routines,
  streamingIds,
  scheduledIds = [],
  asks,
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
  onSnooze,
  onTogglePin,
  onToggleMute,
  onOpenRuns,
}: Props) {
  const { width: listWidth, separator } = useSideWidth("alter.sidebarWidth", 272, 220, 440, "left");
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const syncGutter = () => {
      nav.style.paddingRight = `max(0px, calc(0.5rem - ${nav.offsetWidth - nav.clientWidth}px))`;
    };
    const observer = new ResizeObserver(syncGutter);
    observer.observe(nav, { box: "border-box" });
    syncGutter();
    return () => observer.disconnect();
  }, []);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => setQuery(""), [newChatKey]);
  useEffect(() => {
    if (!searchFor) return;
    setQuery(searchFor.text);
    searchRef.current?.focus();
  }, [searchFor]);
  const [, setTick] = useState(0);
  const running = Object.keys(jobs).length > 0;
  useEffect(() => {
    if (hidden || !running) return;
    const t = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [running, hidden]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; up: boolean; moving: boolean; snoozing?: boolean } | null>(null);
  useEffect(() => { if (hidden) setMenu(null); }, [hidden]);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLElement>(menu.snoozing ? "input" : "button")?.focus();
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
    "flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-sm transition-colors hover:bg-[var(--panel-2)]";
  const startRename = (c: Conversation) => {
    setEditingId(c.id);
    setDraftTitle(c.title);
  };
  const focusChat = (id: string) => requestAnimationFrame(() =>
    navRef.current?.querySelector<HTMLElement>(`[data-chat="${id}"]`)?.focus());
  const commitRename = () => {
    if (editingId) {
      const t = draftTitle.trim();
      if (t) onRename(editingId, t);
    }
    setEditingId(null);
  };
  const q = query.trim().toLowerCase();
  const usedAt = new Map(conversations.map((c) => {
    let i = c.messages.length - 1;
    while (i >= 0 && (c.messages[i].role !== "user" || c.messages[i].hidden)) i--;
    return [c.id, c.messages[i]?.createdAt ?? c.createdAt];
  }));
  const recent = [...conversations].sort((a, b) => usedAt.get(b.id)! - usedAt.get(a.id)!);
  const scoped = activeProjectId
    ? recent.filter((c) => sidebarProject(c, projects)?.id === activeProjectId)
    : recent;
  const typedText = (m: Conversation["messages"][number]) => (m.hidden ? "" : (m.content ?? "").replace(/\s+/g, " "));
  const visibleText = (m: Conversation["messages"][number]) => typedText(m).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const snippet = (c: Conversation) => {
    for (const m of c.messages) {
      for (const text of m.role === "user" ? [visibleText(m), typedText(m)] : [visibleText(m)]) {
        const at = text.toLowerCase().indexOf(q);
        if (at >= 0) return (at > 20 ? "…" : "") + text.slice(Math.max(0, at - 20), at + q.length + 60);
      }
    }
    return "";
  };
  const matches = (c: Conversation) =>
    c.title.toLowerCase().includes(q) ||
    c.messages.some((m) => visibleText(m).toLowerCase().includes(q) || (m.role === "user" && typedText(m).toLowerCase().includes(q)));
  const matched = q ? scoped.filter(matches) : scoped;
  const filtered = [...matched].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  // A routine's runs belong under the routine, not loose in Recent — one row per
  // routine instead of one per run. Chats made before `routineId` existed are
  // matched by the "⏱ <name>" title they were given.
  const routineOf = (c: Conversation) =>
    routines.find((r) => (c.routineId ? r.id === c.routineId : c.title === `⏱ ${r.name}`)) ?? null;
  const runsByRoutine = new Map<string, Conversation[]>();
  const snoozed: Conversation[] = [];
  const loose: Conversation[] = [];
  for (const c of scoped) {
    const r = routineOf(c);
    if (r) runsByRoutine.set(r.id, [...(runsByRoutine.get(r.id) ?? []), c]);
    else if (c.snoozedUntil) snoozed.push(c);
    else loose.push(c);
  }
  const pinned = loose.filter((c) => c.pinned);
  const rest = loose.filter((c) => !c.pinned);
  type Section = { key: string; label: string; items: Conversation[]; projectId?: string | null; folder?: string };
  const groups: Section[] = [];
  const other: Conversation[] = [];
  for (const c of loose) {
    const project = sidebarProject(c, projects);
    const dir = project?.folder ?? c.folder;
    if (!project && !dir) {
      if (!c.pinned) other.push(c);
      continue;
    }
    const key = project ? `p:${project.id}` : `f:${dir}`;
    const g = groups.find((x) => x.key === key);
    const items = c.pinned ? [] : [c];
    if (g) g.items.push(...items);
    else
      groups.push({
        key,
        label: project ? projectLabel(project, projects) : (dir!.replace(/\/+$/, "").split("/").pop() || dir!),
        items,
        projectId: project?.id ?? null,
        folder: dir ?? "",
      });
  }
  const flat: Section[] = rest.length ? [{ key: "recent", label: "Recent", items: rest }] : [];
  const names = [...projects.map((p) => p.name), ...groups.filter((g) => !g.projectId).map((g) => g.label)].map((n) => n.trim().toLowerCase());
  for (const g of groups) {
    if (g.projectId || names.filter((n) => n === g.label.toLowerCase()).length < 2) continue;
    g.label = g.folder!.replace(/\/+$/, "").split("/").slice(-2).join("/");
  }
  const filled = groups.filter((g) => g.items.length);
  const grouped: Section[] = [...filled, ...(other.length ? [{ key: "other", label: "Other chats", items: other }] : [])];
  const chatSections = [
    ...(pinned.length ? [{ key: "pinned", label: "Pinned", items: pinned }] : []),
    ...(activeProjectId || !filled.length ? flat : grouped),
    ...(snoozed.length ? [{ key: "snoozed", label: "Snoozed", items: snoozed }] : []),
  ];
  const sections: Section[] = q
    ? [{ key: "results", label: `Results (${filtered.length})`, items: filtered }]
    : chatSections;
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
  const needsInput = (c: Conversation) => !!asks[c.id]?.length;
  const renderSection = (s: Section) => {
    const folded = !q && collapsed.includes(s.key);
    const isProject = s.folder !== undefined;
    return (
      <div key={s.key}>
        {q ? (
          <p role="status" className="chat-group font-medium text-[var(--txt-dim)]">{s.label}</p>
        ) : (
          <GroupHeader
            label={s.label}
            title={s.folder || s.label}
            folded={folded}
            isProject={isProject}
            needsInput={folded && s.items.some(needsInput)}
            running={folded && s.items.some((c) => streamingIds.includes(c.id))}
            unread={s.items.filter((c) => c.unread && c.id !== activeId).length}
            onToggle={() => toggleGroup(s.key)}
          >
            {isProject && onNewIn && (
              <button
                onClick={() => {
                  if (folded) toggleGroup(s.key);
                  onNewIn(s.projectId ?? null, s.folder || undefined);
                }}
                className="-mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded opacity-0 transition-opacity hover:bg-[var(--panel-2)] hover:text-[var(--txt)] focus-visible:opacity-100 group-hover:opacity-100"
                title={`New chat in ${s.label}`}
                aria-label={`New chat in ${s.label}`}
              >
                <IconPlus />
              </button>
            )}
          </GroupHeader>
        )}
        {!folded && <div className="space-y-0.5">{s.items.map((c) => renderChat(c, isProject))}</div>}
      </div>
    );
  };
  const revealed = useRef(activeId);
  useEffect(() => {
    if (!activeId || hidden || q) return;
    if (revealed.current !== activeId) {
      revealed.current = activeId;
      const key = chatSections.find((s) => s.items.some((c) => c.id === activeId))?.key;
      if (key && collapsed.includes(key)) toggleGroup(key);
    }
    const frame = requestAnimationFrame(() =>
      navRef.current?.querySelector(`[data-chat="${activeId}"]`)?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [activeId, hidden, !q]);
  // Every routine shows, even with no run yet, so the sidebar is the routine list.
  const labels = routineLabels(routines);
  const routineRows = routines.map((r) => ({ routine: r, runs: runsByRoutine.get(r.id) ?? [] }));

  const openChat = (id: string) => {
    onSelect(id);
  };
  const renderChat = (c: Conversation, nested: boolean) => (
    <div
      key={c.id}
      className={`chat-row group relative flex items-center rounded-lg pr-1 ${nested ? "nested" : ""} py-0.5 cursor-pointer transition-colors ${
        c.id === activeId
          ? "bg-[var(--selected-row)] text-[var(--txt)]"
          : "text-[var(--chat-title)] hover:bg-[var(--panel)] hover:text-[var(--txt)]"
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
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              commitRename();
              focusChat(c.id);
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setEditingId(null);
              focusChat(c.id);
            }
          }}
          className="flex-1 min-w-0 bg-transparent border-b border-[var(--bd)] focus:border-zinc-500 text-[var(--txt)] focus:outline-none"
        />
      ) : (
        <button
          data-chat={c.id}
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
          {!needsInput(c) && streamingIds.includes(c.id) && (
            <span
              className={`${nested ? "absolute left-3" : "mr-2"} h-2 w-2 shrink-0 rounded-full bg-indigo-500 motion-safe:animate-pulse`}
              title="Running"
            />
          )}
          <span className="min-w-0 flex-1">
            <span title={c.title} className={`block truncate leading-snug ${c.unread && c.id !== activeId ? "text-[var(--txt)]" : ""}`}>
              {c.pinned && <span className="mr-1.5 text-[var(--txt-faint)]">★</span>}
              {c.title}
            </span>
            {q && !c.title.toLowerCase().includes(q) && (
              <span className="block truncate pb-0.5 text-xs leading-tight text-[var(--txt-faint)]">{snippet(c)}</span>
            )}
            {c.snoozedUntil && (
              <span className="block truncate text-xs text-[var(--txt-dim)]">
                Until {new Date(c.snoozedUntil).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
              </span>
            )}
            {needsInput(c) ? (
              <span className="block pb-1 text-xs font-medium leading-4 text-[var(--txt)]">
                {asks[c.id][0].questions ? "Waiting for your answer" : "Waiting for approval"}
              </span>
            ) : streamingIds.includes(c.id) && jobs[c.id] && (
              <span className="flex gap-2 pb-1 text-xs leading-4 text-[var(--txt-dim)]" title={jobs[c.id].step}>
                <span className="min-w-0 flex-1 truncate">{jobs[c.id].step || "Thinking"}</span>
                <span className="shrink-0 tabular-nums">{since(jobs[c.id].since)}</span>
              </span>
            )}
          </span>
          {c.muted && (
            <span className="ml-1 shrink-0 scale-75 text-[var(--txt-faint)]" role="img" aria-label="Notifications muted" title="Notifications muted">
              <IconBellOff />
            </span>
          )}
          {scheduledIds.includes(c.id) && (
            <span className="ml-1 shrink-0 scale-75 text-[var(--txt-faint)]" title="Has a message scheduled to send later">
              <IconClock />
            </span>
          )}
          {c.unread && c.id !== activeId && !streamingIds.includes(c.id) && (
            <span className={`absolute ${nested ? "left-3" : "left-0"} h-1.5 w-1.5 rounded-full bg-[var(--txt)]`} title="New reply" />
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
        className={`ml-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] transition-opacity ${
          menu?.id === c.id ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100 group-has-[:focus-visible]:opacity-100"
        } ${!q && !needsInput(c) && !streamingIds.includes(c.id) && menu?.id !== c.id ?
          "absolute right-1 group-hover:static focus:static group-has-[:focus-visible]:static" : ""
        }`}
        title="More"
        aria-expanded={menu?.id === c.id}
        aria-label={`More actions for ${c.title}`}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4 fill-current">
          <circle cx="3" cy="8" r="1.25" />
          <circle cx="8" cy="8" r="1.25" />
          <circle cx="13" cy="8" r="1.25" />
        </svg>
      </button>
      {menu?.id === c.id && (
        <>
          <div className="fixed inset-0 z-30" onClick={(e) => { e.stopPropagation(); setMenu(null); }} />
          <div
            ref={menuRef}
            role="group"
            aria-label={menu.moving ? "Move to project" : "Chat actions"}
            onKeyDown={(e) => {
              if (menu.snoozing) return;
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
            className={`fixed z-40 ${menu.snoozing ? "w-60" : "w-48"} overflow-y-auto -translate-x-full rounded-lg border border-[var(--bd)] bg-[var(--modal)] py-1 shadow-2xl`}
            style={{ left: menu.snoozing ? `max(15rem, ${menu.x}px)` : menu.x, [menu.up ? "bottom" : "top"]: menu.y, maxHeight: `calc(100vh - ${menu.y + 8}px)` }}
            onClick={(e) => e.stopPropagation()}
          >
            {menu.snoozing ? (
              <form className="space-y-2 p-2 text-sm" onSubmit={event => {
                event.preventDefault();
                const input = event.currentTarget.querySelector("input")!;
                const until = new Date(input.value).getTime();
                if (!(until > Date.now())) {
                  input.setCustomValidity("Choose a future time.");
                  input.reportValidity();
                  return;
                }
                onSnooze(c.id, until);
                setMenu(null);
              }}>
                <label className="block">
                  Snooze until
                  <input type="datetime-local" required onInput={e => e.currentTarget.setCustomValidity("")}
                    className="mt-1 block w-full rounded border border-[var(--bd)] bg-[var(--panel)] p-1" />
                </label>
                <div className="flex justify-end gap-3">
                  <button type="button" onClick={() => setMenu(null)}>Cancel</button>
                  <button className="rounded bg-[var(--txt)] px-2 py-1 text-[var(--bg)]">Snooze</button>
                </div>
              </form>
            ) : menu.moving ? (
              <>
                <button onClick={() => setMenu({ ...menu, moving: false })} className={`${menuItem} text-[var(--txt-dim)]`}>
                  <span className="flex items-center gap-1.5"><span aria-hidden className="rotate-180"><IconChevronRight /></span>Move to project</span>
                </button>
                <div className="my-1 border-t border-[var(--bd-soft)]" />
                {[{ id: null as string | null, name: "No project" }, ...projects.map(p => ({ id: p.id, name: projectLabel(p, projects) }))].map((p) => (
                  <button
                    key={p.id ?? "none"}
                    onClick={() => { onMoveToProject(c.id, p.id); setMenu(null); }}
                    className={`${menuItem} ${(sidebarProject(c, projects)?.id ?? null) === p.id ? "text-[var(--txt)]" : "text-[var(--txt-dim)]"}`}
                  >
                    <span className="truncate" title={p.name}>{p.name}</span>
                    {(sidebarProject(c, projects)?.id ?? null) === p.id && <span className="shrink-0 text-[var(--txt-faint)]"><IconCheck /></span>}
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
                {!routineOf(c) && (
                  <button onClick={() => { onSnooze(c.id, c.snoozedUntil ? undefined : Date.now() + 3600000); setMenu(null); }}
                    className={`${menuItem} text-[var(--txt)]`}>
                    {c.snoozedUntil ? "Wake now" : "Snooze for 1 hour"}
                  </button>
                )}
                {!routineOf(c) && !c.snoozedUntil && (
                  <button onClick={() => setMenu({ ...menu, snoozing: true })} className={menuItem}>
                    Snooze until…
                  </button>
                )}
                <button onClick={() => { onToggleMute(c.id); setMenu(null); }} className={`${menuItem} text-[var(--txt)]`}>
                  {c.muted ? "Unmute notifications" : "Mute notifications"}
                </button>
                <div className="my-1 border-t border-[var(--bd-soft)]" />
                <button onClick={() => setMenu({ ...menu, moving: true })} className={`${menuItem} text-[var(--txt)]`}>
                  Move to project
                  <span aria-hidden className="text-[var(--txt-faint)]"><IconChevronRight /></span>
                </button>
                <div className="my-1 border-t border-[var(--bd-soft)]" />
                <button
                  onClick={async () => {
                    setMenu(null);
                    trigger.current?.focus();
                    if (await confirmDialog(`Delete "${c.title}"?${streamingIds.includes(c.id) ? " It is still working and will be stopped." : ""} This can't be undone.`, { destructive: true, confirmLabel: "Delete" })) onDelete(c.id);
                  }}
                  className={`${menuItem} text-[var(--danger)]`}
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
    <aside style={hidden ? { display: "none" } : { width: listWidth }} aria-label="Chat sidebar" className="chat-list relative pr-2 min-w-[220px] flex flex-col border-r border-[var(--bd-soft)] bg-[var(--sidebar)]">
      <div {...separator} aria-label="Resize chat list" className="pane-grip right-0" />
      <div data-tauri-drag-region className="h-[var(--header-height)] shrink-0 flex items-center justify-center px-4">
        <div className="flex items-center gap-2 pointer-events-none">
          <Logo size={18} />
          <span className="text-[length:var(--type-ui)] font-semibold tracking-tight text-[var(--txt)]">Alter</span>
        </div>
      </div>

      <div className="flex flex-col gap-0.5 px-2 pt-2">
        <button
          onClick={() => { setQuery(""); onNew(); }}
          className="flex h-[var(--row-height)] w-full items-center gap-2 rounded-lg px-2 text-sm text-[var(--txt)] transition-colors hover:bg-[var(--panel-2)]"
        >
          <span className="flex w-4 justify-center"><IconPlus /></span>
          New chat
          <kbd aria-hidden="true" className="ml-auto font-sans text-xs font-normal text-[var(--txt-dim)]">{IS_MAC ? "⌘N" : "Ctrl+N"}</kbd>
        </button>
        <div className="relative">
          <span className="pointer-events-none absolute left-2 top-1/2 flex w-4 -translate-y-1/2 justify-center text-[var(--txt-faint)]">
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
            className="h-[var(--row-height)] w-full rounded-lg bg-transparent border border-transparent hover:bg-[var(--panel-2)] focus:bg-[var(--panel)] pl-8 pr-8 text-sm text-[var(--txt)] placeholder:text-[var(--txt-faint)] focus:outline-none focus:border-[var(--bd)]"
          />
          {query && (
            <button
              onClick={() => { setQuery(""); searchRef.current?.focus(); }}
              className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded hover:bg-[var(--panel-2)] text-[var(--txt-faint)] hover:text-[var(--txt)]"
              title="Clear search"
              aria-label="Clear search"
            >
              <IconClose />
            </button>
          )}
        </div>
        <div className="relative border-b border-[var(--bd-soft)] pb-1.5">
          <SelectField variant="project" title="Project" value={activeProjectId ?? ""}
            options={[
              { value: "", label: "All chats" },
              ...projects.map(project => ({ value: project.id, label: projectLabel(project, projects) })),
              { value: "__new__", label: "＋ New project…", action: true },
            ]}
            onChange={value => {
              setQuery("");
              if (value === "__new__") onNewProject();
              else onSelectProject(value || null);
            }}
          />
        </div>
      </div>

      <nav ref={navRef} aria-label="Chats" className="flex-1 overflow-y-scroll pl-2 pb-4">
        {sections.filter((s) => s.key === "pinned").map(renderSection)}
        {!q && routineRows.length > 0 && (
          <div>
            <GroupHeader label="Routines" needsInput={routineRows.some(({ runs }) => runs.some(needsInput))}
              unread={routineRows.reduce((n, { runs }) => n + runs.filter((c) => c.unread && c.id !== activeId).length, 0)} folded={collapsed.includes("routines")} onToggle={() => toggleGroup("routines")} />
            {!collapsed.includes("routines") && <div className="space-y-0.5">
              {routineRows.map(({ routine, runs }) => {
                const activeHere = runs.some((x) => x.id === activeId);
                const waiting = runs.some(needsInput);
                const running = !waiting && runs.some((x) => streamingIds.includes(x.id));
                return (
                  <button
                    key={routine.id}
                    className={`group flex h-8 w-full items-center rounded-lg px-2 text-left text-sm cursor-pointer transition-colors ${
                      activeHere
                        ? "bg-[var(--selected-row)] text-[var(--txt)]"
                        : "text-[var(--chat-title)] hover:bg-[var(--panel)] hover:text-[var(--txt)]"
                    }`}
                    onClick={() => onOpenRuns(routine.id)}
                    title={`${labels.has(routine.id) ? routine.prompt + " · " : ""}${runs.length ? `${runs.length} run${runs.length > 1 ? "s" : ""}` : "No runs yet"}${routine.enabled ? "" : " · paused"}`}
                  >
                    {/* A dot means running, nothing else — a permanent one would read
                        as "this is going" on a routine that is merely scheduled. */}
                    {running && <span className="mr-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--txt-dim)] animate-pulse" />}
                    <span className={`flex-1 truncate ${routine.enabled ? "" : "text-[var(--txt-faint)]"}`}>{labels.get(routine.id) ?? routine.name}</span>
                    {waiting ? <span className="ml-1.5 shrink-0 text-xs font-medium text-[var(--txt)]">Needs input</span> : runs.length > 0 && (
                      <span className="ml-1.5 flex shrink-0 items-center gap-1.5 text-xs text-[var(--txt-faint)]">
                        {runs.some((c) => c.unread && c.id !== activeId) && <span className="h-1.5 w-1.5 rounded-full bg-[var(--txt)]" title="New result" />}
                        {runs.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>}
          </div>
        )}
        {sections.filter((s) => s.key !== "pinned").map(renderSection)}
        {conversations.length === 0 && <p className="px-2 py-6 text-center text-[0.8125rem] text-[var(--txt-faint)]">No chats yet</p>}
        {conversations.length > 0 && filtered.length === 0 && (
          <div className="px-2 py-6 text-center text-[0.8125rem] text-[var(--txt-faint)]">
            <p>{!q ? "No chats here yet" : activeProjectId ? "No chats match in this project" : "No chats match"}</p>
            {q && activeProjectId && conversations.some(matches) && (
              <button onClick={() => onSelectProject(null)} className="mt-1 text-[var(--txt)] underline underline-offset-2">Search all chats</button>
            )}
          </div>
        )}
      </nav>
    </aside>
  );
}
