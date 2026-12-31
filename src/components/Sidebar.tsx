import { useEffect, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { composing } from "../lib/escape";
import { Conversation, IS_MAC, Project, Routine, routineLabels } from "../lib/store";
import { projectLabel, sidebarProject } from "../lib/chatProject";
import { routineOf as findRoutine } from "../lib/routineState";
import { confirmDialog } from "../lib/confirm";
import type { ToolAsk } from "../lib/api";
import { useSideWidth } from "../lib/useSideWidth";
import ChatSelection, { useChatSelection } from "./ChatSelection";
import SelectField from "./SelectField";
import { dayStart, pad } from "./SendLater";
import { IconBellOff, IconCheck, IconChevronRight, IconClock, IconFolder, IconFolderOpen, IconPlus } from "./Icons";

interface Props {
  hidden: boolean;
  covered: boolean;
  conversations: Conversation[];
  activeId: string | null;
  listed: React.MutableRefObject<string[]>;
  routines: Routine[];
  streamingIds: string[];
  scheduledIds?: string[];
  asks: Record<string, ToolAsk[]>;
  projects: Project[];
  activeProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  onNewProject: () => void;
  onMoveToProject: (ids: string[], projectId: string | null) => void;
  onSelect: (id: string) => void;
  onNewIn?: (projectId: string | null, folder?: string) => void;
  onDelete: (ids: string[]) => void;
  onArchive: (ids: string[], on: boolean) => Promise<boolean>;
  renaming?: { id: string };
  onRename: (id: string, title: string) => void;
  onNewTitle: (id: string) => void;
  onSnooze: (ids: string[], until?: number) => void;
  onTogglePin: (id: string) => void;
  onOrderPins: (ids: string[]) => void;
  onToggleMute: (id: string) => void;
  onOpenRuns: (routineId: string) => void;
  notice?: React.ReactNode;
}

const tomorrowMorning = () => {
  const d = dayStart(1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:00`;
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
        <span dir="auto" className="truncate">{label}</span>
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

const rowsAtOnce = 100;

type Range = [from: number, to: number];

function joined(ranges: Range[], length: number): Range[] {
  const out: Range[] = [];
  const inside = ranges.map(([from, to]): Range => [Math.max(0, from), Math.min(length, to)]).filter(([from, to]) => from < to);
  for (const [from, to] of inside.sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

function HiddenRows({ from, rows, extra, onReach }: { from: number; rows: number; extra: number; onReach: (range: Range) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const list = el.closest("nav")!;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      const seen = list.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const rowAt = (y: number) => from + Math.round((y - box.top) / box.height * rows);
      onReach([rowAt(seen.top) - rowsAtOnce, rowAt(seen.bottom) + rowsAtOnce]);
    }, { root: list, rootMargin: "600px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [from, rows]);
  return <div ref={ref} aria-hidden style={{ height: `calc(${rows} * (var(--row-height) + 0.125rem) + ${extra - 0.125}rem)` }} />;
}

export default function Sidebar({
  hidden,
  covered,
  conversations,
  activeId,
  listed,
  routines,
  streamingIds,
  scheduledIds = [],
  asks,
  projects,
  activeProjectId,
  onSelectProject,
  onNewProject,
  onMoveToProject,
  onSelect,
  onNewIn,
  onDelete,
  onArchive,
  renaming,
  onRename,
  onNewTitle,
  onSnooze,
  onTogglePin,
  onOrderPins,
  onToggleMute,
  onOpenRuns,
  notice,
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
  const menuRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; up: boolean; moving: boolean; snoozing?: boolean } | null>(null);
  useEffect(() => { if (hidden || covered) setMenu(null); }, [hidden, covered]);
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
  const drawn = useRef(new Map<string, Range>());
  const wanted = useRef<string>();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const chatRow = (id?: string) => navRef.current?.querySelector<HTMLElement>(`[data-chat="${id}"]`);
  const focusChat = (id?: string, preventScroll = false) => {
    wanted.current = id;
    if (id && !chatRow(id)) redraw();
    requestAnimationFrame(() => (chatRow(id) ?? navRef.current?.querySelector("button"))?.focus({ preventScroll }));
  };
  const nextChat = (id: string) => {
    const index = listed.current.indexOf(id);
    return listed.current[index + 1] ?? listed.current[index - 1];
  };
  const openMenu = (id: string, button: HTMLButtonElement) => {
    trigger.current = button;
    const r = button.getBoundingClientRect();
    const up = r.top > window.innerHeight - r.bottom;
    setMenu((cur) =>
      cur?.id === id ? null : { id, x: r.right, y: up ? window.innerHeight - r.top + 4 : r.bottom + 4, up, moving: false }
    );
  };
  const closeMenu = (id: string, e: React.MouseEvent) => {
    setMenu(null);
    focusChat(id, e.detail > 0);
  };
  const commitRename = () => {
    if (editingId) {
      const t = draftTitle.trim();
      if (t) onRename(editingId, t);
    }
    setEditingId(null);
  };
  const usedAt = new Map(conversations.map((c) => {
    let i = c.messages.length - 1;
    while (i >= 0 && (c.messages[i].role !== "user" || c.messages[i].hidden)) i--;
    return [c.id, Math.max(c.messages[i]?.createdAt ?? c.createdAt, c.wokeAt ?? 0)];
  }));
  const recent = [...conversations].sort((a, b) => usedAt.get(b.id)! - usedAt.get(a.id)!);
  const inFilter = (c: Conversation) => !activeProjectId || sidebarProject(c, projects)?.id === activeProjectId;
  const scoped = recent.filter(inFilter);
  const filtered = [...scoped].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  // A routine's runs belong under the routine, not loose in Recent — one row per
  // routine instead of one per run. Chats made before `routineId` existed are
  // matched by the "⏱ <name>" title they were given.
  const routineOf = (c: Conversation) => findRoutine(c, routines);
  const runsByRoutine = new Map<string, Conversation[]>();
  const snoozed: Conversation[] = [];
  const archived: Conversation[] = [];
  const loose: Conversation[] = [];
  for (const c of recent) {
    const r = routineOf(c);
    if (r) runsByRoutine.set(r.id, [...(runsByRoutine.get(r.id) ?? []), c]);
    else if (!inFilter(c)) continue;
    else if (c.archived) archived.push(c);
    else if (c.snoozedUntil) snoozed.push(c);
    else loose.push(c);
  }
  const byPin = (a: Conversation, b: Conversation) => (a.pinOrder ?? -1) - (b.pinOrder ?? -1);
  const pinned = loose.filter((c) => c.pinned).sort(byPin);
  const [dragged, setDragged] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean } | null>(null);
  const movePin = (id: string, target: string, after: boolean) => {
    const ids = recent.filter((c) => c.pinned && !c.archived).sort(byPin).map((c) => c.id).filter((x) => x !== id);
    if (id === target || !ids.includes(target)) return;
    ids.splice(ids.indexOf(target) + Number(after), 0, id);
    onOrderPins(ids);
  };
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
        label: project ? projectLabel(project, projects) : (dir!.split(/[\\/]/).filter(Boolean).pop() || dir!),
        items,
        projectId: project?.id ?? null,
        folder: dir ?? "",
      });
  }
  const flat: Section[] = rest.length ? [{ key: "recent", label: "Recent", items: rest }] : [];
  const names = [...projects.map((p) => p.name), ...groups.filter((g) => !g.projectId).map((g) => g.label)].map((n) => n.trim().toLowerCase());
  for (const g of groups) {
    if (g.projectId || names.filter((n) => n === g.label.toLowerCase()).length < 2) continue;
    g.label = g.folder!.split(/[\\/]/).filter(Boolean).slice(-2).join("/");
  }
  const filled = groups.filter((g) => g.items.length);
  const grouped: Section[] = [...filled, ...(other.length ? [{ key: "other", label: "Other chats", items: other }] : [])];
  const chatSections = [
    ...(pinned.length ? [{ key: "pinned", label: "Pinned", items: pinned }] : []),
    ...(activeProjectId || !filled.length ? flat : grouped),
    ...(snoozed.length ? [{ key: "snoozed", label: "Snoozed", items: snoozed }] : []),
    ...(archived.length ? [{ key: "archived", label: "Archived", items: archived }] : []),
  ];
  const sections: Section[] = chatSections;
  const [collapsed, setCollapsed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("alter.collapsedGroups") || "[]");
    } catch {
      return [];
    }
  });
  const startsFolded = ["routines", "archived"];
  const isFolded = (key: string) => startsFolded.includes(key) ? !collapsed.includes(`${key}:open`) : collapsed.includes(key);
  const toggleGroup = (group: string) =>
    setCollapsed((prev) => {
      const key = startsFolded.includes(group) ? `${group}:open` : group;
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      try {
        localStorage.setItem("alter.collapsedGroups", JSON.stringify(next));
      } catch {}
      return next;
    });
  const needsInput = (c: Conversation) => !!asks[c.id]?.length;
  const waitsFor = (c: Conversation) => {
    if (needsInput(c)) return asks[c.id][0].questions ? "Waiting for your answer" : "Waiting for approval";
    const open = c.unread && c.id !== activeId ? c.asked?.filter(a => !a.done) : undefined;
    return open?.length ? open.some(a => a.options) ? "Has a question for you" : "Has a message for you" : "";
  };
  const isTall = (c: Conversation) => !!c.snoozedUntil || !!waitsFor(c);
  const extraRem = (c: Conversation) => isTall(c) ? (c.snoozedUntil ? 1 : 0) + (waitsFor(c) ? 1.25 : 0) - 0.296875 : 0;
  listed.current = sections.flatMap((s) => isFolded(s.key) ? [] : s.items.map((c) => c.id));
  const selection = useChatSelection(listed.current, activeId, navRef);
  useEffect(() => { if (hidden) selection.clear(); }, [hidden]);
  const selected = conversations.filter((c) => selection.ids.includes(c.id));
  const allArchived = selected.every((c) => c.archived);
  const archiveSelected = async () => {
    if (await onArchive(selection.ids, !allArchived)) selection.clear();
  };
  const deleteSelected = async () => {
    const working = selected.filter((c) => streamingIds.includes(c.id)).length;
    const title = selected.length === 1 ? `"${selected[0].title}"` : `${selected.length} chats`;
    const stops = !working ? "" : selected.length === 1 ? " It is still working and will be stopped." : ` ${working} ${working === 1 ? "is" : "are"} still working and will be stopped.`;
    if (!(await confirmDialog(`Delete ${title}?${stops} This can't be undone.`, { destructive: true, confirmLabel: "Delete" }))) return;
    selection.clear();
    onDelete(selected.map((c) => c.id));
  };
  let spare = rowsAtOnce;
  const renderSection = (s: Section) => {
    const folded = isFolded(s.key);
    const isProject = s.folder !== undefined;
    const kept = [activeId, editingId, wanted.current, menu?.id, dragged];
    const first = folded ? 0 : Math.min(spare, s.items.length);
    spare -= first;
    const ranges = joined([[0, first], drawn.current.get(s.key) ?? [0, 0],
      ...s.items.flatMap((c, i): Range[] => kept.includes(c.id) ? [[i - rowsAtOnce / 2, i + rowsAtOnce / 2]] : [])], s.items.length);
    if (ranges[0]?.[0] !== 0) ranges.unshift([0, 0]);
    return (
      <div key={s.key}>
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
        {!folded && <div className="space-y-0.5">
          {ranges.flatMap(([from, to], i) => {
            const next = ranges[i + 1]?.[0] ?? s.items.length;
            return [...s.items.slice(from, to).map((c) => renderChat(c, isProject)), next > to && <HiddenRows key={`hidden-${i}`} from={to} rows={next - to}
              extra={s.items.slice(to, next).reduce((sum, c) => sum + extraRem(c), 0)} onReach={(range) => {
                drawn.current.set(s.key, range);
                redraw();
              }} />];
          })}
        </div>}
      </div>
    );
  };
  const revealed = useRef(activeId);
  useEffect(() => {
    if (!activeId || hidden) return;
    if (revealed.current !== activeId) {
      revealed.current = activeId;
      wanted.current = undefined;
      const key = chatSections.find((s) => s.items.some((c) => c.id === activeId))?.key;
      if (key && isFolded(key)) toggleGroup(key);
    }
    const frame = requestAnimationFrame(() =>
      chatRow(activeId)?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [activeId, hidden]);
  useEffect(() => {
    const section = renaming && chatSections.find((s) => s.items.some((c) => c.id === renaming.id));
    if (!section) return;
    if (isFolded(section.key)) toggleGroup(section.key);
    startRename(section.items.find((c) => c.id === renaming.id)!);
  }, [renaming]);
  const labels = routineLabels(routines);
  const hasNews = (runs: Conversation[]) => runs.some((c) => needsInput(c) || c.unread || c.id === activeId);
  const routineRows = routines.map((r) => ({ routine: r, runs: runsByRoutine.get(r.id) ?? [] }))
    .filter(({ routine, runs }) => !activeProjectId || !routine.projectId || routine.projectId === activeProjectId || hasNews(runs));

  const routineNews = routineRows.some(({ runs }) => hasNews(runs));
  const [routinesShown, setRoutinesShown] = useState(false);
  useEffect(() => { if (routineNews) setRoutinesShown(true); }, [routineNews]);
  const routinesFolded = isFolded("routines") && !routinesShown;
  const toggleRoutines = () => {
    if (routinesFolded || !isFolded("routines")) toggleGroup("routines");
    setRoutinesShown(false);
  };

  const openChat = (id: string) => {
    onSelect(id);
  };
  const renderChat = (c: Conversation, nested: boolean) => {
    const dim = c.id === activeId || selection.has(c.id) ? "text-[var(--selected-dim)]" : "text-[var(--txt-dim)]";
    const twoLines = editingId !== c.id && isTall(c);
    const bulk = selection.ids.length > 1 && selection.has(c.id);
    const onTitle = twoLines ? "self-start mt-[0.6875em] -translate-y-1/2" : "";
    return (
    <div
      key={c.id}
      onFocus={() => { wanted.current = c.id; }}
      onContextMenu={(e) => {
        if (editingId === c.id) return;
        e.preventDefault();
        if (menu) setMenu(null);
        else openMenu(c.id, e.currentTarget.querySelector<HTMLButtonElement>("[data-more]")!);
      }}
      {...(pinned.length > 1 && pinned.includes(c) && editingId !== c.id && {
        draggable: true,
        onDragStart: (e: React.DragEvent) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("application/x-alter-chat", c.id);
          setDragged(c.id);
        },
        onDragOver: (e: React.DragEvent) => {
          if (!dragged) return;
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          const after = e.clientY > box.top + box.height / 2;
          if (dropAt?.id !== c.id || dropAt.after !== after) setDropAt({ id: c.id, after });
        },
        onDrop: (e: React.DragEvent) => {
          e.preventDefault();
          if (dragged && dropAt) movePin(dragged, dropAt.id, dropAt.after);
          setDragged(null);
          setDropAt(null);
        },
        onDragEnd: () => {
          setDragged(null);
          setDropAt(null);
        },
      })}
      className={`chat-row group relative flex items-center rounded-lg pr-1 ${nested ? "nested" : ""} py-0.5 cursor-pointer transition-colors ${
        c.id === activeId || selection.has(c.id)
          ? "bg-[var(--selected-row)] text-[var(--txt)]"
          : "text-[var(--chat-title)] hover:bg-[var(--panel)] hover:text-[var(--txt)]"
      }`}
    >
      {dragged && dragged !== c.id && dropAt?.id === c.id && <span aria-hidden className={`absolute inset-x-1 h-0.5 rounded bg-[var(--txt)] ${dropAt.after ? "-bottom-0.5" : "-top-0.5"}`} />}
      {editingId === c.id ? (
        <input
          autoFocus
          aria-label="Chat title"
          value={draftTitle}
          onChange={(e) => setDraftTitle(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (composing(e.nativeEvent)) return;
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
          className="flex min-h-6 min-w-0 flex-1 select-none items-center rounded-md text-left"
          aria-current={activeId === c.id ? "page" : undefined}
          onClick={(e) => { if (!selection.click(e, c.id)) openChat(c.id); }}
          onDoubleClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey) startRename(c); }}
          onKeyDown={(e) => {
            if (e.key === "F2") {
              e.preventDefault();
              startRename(c);
            }
            if (["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key) && !e.altKey && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              const ids = listed.current;
              const id = ids[e.key === "Home" ? 0 : e.key === "End" ? ids.length - 1 : ids.indexOf(c.id) + (e.key === "ArrowUp" ? -1 : 1)];
              wanted.current = id;
              if (id && !chatRow(id)) flushSync(redraw);
              chatRow(id)?.focus();
            }
            if (e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && pinned.includes(c)) {
              e.preventDefault();
              const next = pinned[pinned.indexOf(c) + (e.key === "ArrowUp" ? -1 : 1)];
              if (next) {
                movePin(c.id, next.id, e.key === "ArrowDown");
                focusChat(c.id);
              }
            }
          }}
        >
          {!needsInput(c) && streamingIds.includes(c.id) && (
            <span
              className={`${onTitle} ${nested ? "absolute left-1 h-1.5 w-1.5" : "mr-2 h-2 w-2"} shrink-0 rounded-full bg-indigo-500 motion-safe:animate-pulse`}
              title="Running"
            />
          )}
          <span className="min-w-0 flex-1">
            <span dir="auto" title={c.title} className={`block truncate leading-snug ${selection.has(c.id) ? "font-medium" : ""} ${c.unread && c.id !== activeId ? "text-[var(--txt)]" : ""}`}>
              {selection.has(c.id) && <span role="img" aria-label="Selected" className="mr-1.5 inline-block align-[-0.125em] [&_svg]:h-3.5 [&_svg]:w-3.5"><IconCheck /></span>}
              {c.pinned && !pinned.includes(c) && <span className="mr-1.5 text-[var(--txt-faint)]">★</span>}
              {c.title}
            </span>
            {c.snoozedUntil && (
              <span className={`block truncate text-xs ${dim}`}>
                Until {new Date(c.snoozedUntil).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
              </span>
            )}
            {waitsFor(c) && (
              <span className="block pb-1 text-xs font-medium leading-4 text-[var(--txt)]">
                {waitsFor(c)}
              </span>
            )}
          </span>
          {c.muted && (
            <span className={`${onTitle} ml-1 shrink-0 scale-75 text-[var(--txt-faint)]`} role="img" aria-label="Notifications muted" title="Notifications muted">
              <IconBellOff />
            </span>
          )}
          {scheduledIds.includes(c.id) && (
            <span className={`${onTitle} ml-1 shrink-0 scale-75 text-[var(--txt-faint)]`} title="Has a message scheduled to send later">
              <IconClock />
            </span>
          )}
          {c.unread && c.id !== activeId && !streamingIds.includes(c.id) && (
            <span className={`${onTitle} absolute ${nested ? "left-1" : "left-0"} h-1.5 w-1.5 rounded-full bg-[var(--txt)]`} title="New reply" />
          )}
        </button>
      )}
      <button
        onClick={(e) => {
          e.stopPropagation();
          openMenu(c.id, e.currentTarget);
        }}
        data-more
        className={`${onTitle} ml-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] transition-opacity ${
          menu?.id === c.id ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100 group-has-[:focus-visible]:opacity-100"
        } ${!needsInput(c) && !streamingIds.includes(c.id) && menu?.id !== c.id ?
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
                onSnooze([c.id], until);
                setMenu(null);
                focusChat(c.id);
              }}>
                <label className="block">
                  Snooze until
                  <input type="datetime-local" required defaultValue={tomorrowMorning()} onInput={e => e.currentTarget.setCustomValidity("")}
                    className="mt-1 block w-full rounded border border-[var(--bd)] bg-[var(--panel)] p-1" />
                </label>
                <div className="flex justify-end gap-3">
                  <button type="button" onClick={(e) => closeMenu(c.id, e)}>Cancel</button>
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
                    onClick={(e) => {
                      onMoveToProject(bulk ? selection.ids : [c.id], p.id);
                      if (bulk) selection.clear();
                      closeMenu(c.id, e);
                    }}
                    className={`${menuItem} ${!bulk && (sidebarProject(c, projects)?.id ?? null) === p.id ? "text-[var(--txt)]" : "text-[var(--txt-dim)]"}`}
                  >
                    <span dir="auto" className="truncate" title={p.name}>{p.name}</span>
                    {!bulk && (sidebarProject(c, projects)?.id ?? null) === p.id && <span className="shrink-0 text-[var(--txt-faint)]"><IconCheck /></span>}
                  </button>
                ))}
              </>
            ) : bulk ? (
              <>
                <button onClick={() => { setMenu(null); void archiveSelected(); }} className={menuItem}>{allArchived ? "Unarchive" : "Archive"} {selected.length} chats</button>
                {!selected.some((x) => x.archived) && (
                  <button onClick={(e) => { onSnooze(selection.ids, Date.now() + 3600000); selection.clear(); closeMenu(c.id, e); }} className={menuItem}>Snooze for 1 hour</button>
                )}
                <button onClick={() => setMenu({ ...menu, moving: true })} className={menuItem}>
                  Move to project
                  <span aria-hidden className="text-[var(--txt-faint)]"><IconChevronRight /></span>
                </button>
                <button onClick={(e) => { selection.clear(); closeMenu(c.id, e); }} className={menuItem}>Clear selection</button>
                <div className="my-1 border-t border-[var(--bd-soft)]" />
                <button onClick={() => { setMenu(null); void deleteSelected(); }} className={`${menuItem} text-[var(--danger)]`}>Delete {selected.length} chats</button>
              </>
            ) : (
              <>
                <button onClick={(e) => { onTogglePin(c.id); closeMenu(c.id, e); }} className={`${menuItem} text-[var(--txt)]`}>
                  {c.pinned ? "Unpin" : "Pin"}
                </button>
                <button onClick={() => { startRename(c); setMenu(null); }} className={`${menuItem} text-[var(--txt)]`}>
                  Rename
                </button>
                <button onClick={(e) => { onNewTitle(c.id); closeMenu(c.id, e); }} className={menuItem} title="Alter writes a title from your messages">New title</button>
                <button onClick={(e) => { selection.toggle(c.id); closeMenu(c.id, e); }} className={menuItem}>{selection.has(c.id) ? "Deselect" : "Select"}</button>
                {!routineOf(c) && !c.archived && (
                  <button onClick={(e) => { onSnooze([c.id], c.snoozedUntil ? undefined : Date.now() + 3600000); closeMenu(c.id, e); }}
                    className={`${menuItem} text-[var(--txt)]`}>
                    {c.snoozedUntil ? "Wake now" : "Snooze for 1 hour"}
                  </button>
                )}
                {!routineOf(c) && !c.archived && !c.snoozedUntil && (
                  <button onClick={() => setMenu({ ...menu, snoozing: true })} className={menuItem}>
                    Snooze until…
                  </button>
                )}
                <button onClick={(e) => { onToggleMute(c.id); closeMenu(c.id, e); }} className={`${menuItem} text-[var(--txt)]`}>
                  {c.muted ? "Unmute notifications" : "Mute notifications"}
                </button>
                <div className="my-1 border-t border-[var(--bd-soft)]" />
                <button onClick={() => setMenu({ ...menu, moving: true })} className={`${menuItem} text-[var(--txt)]`}>
                  Move to project
                  <span aria-hidden className="text-[var(--txt-faint)]"><IconChevronRight /></span>
                </button>
                <div className="my-1 border-t border-[var(--bd-soft)]" />
                {!routineOf(c) && (
                  <button
                    onClick={async (e) => {
                      if (c.archived) {
                        void onArchive([c.id], false);
                        return closeMenu(c.id, e);
                      }
                      const mouse = e.detail > 0;
                      setMenu(null);
                      trigger.current?.focus();
                      const next = nextChat(c.id);
                      if (await onArchive([c.id], true) && c.id !== activeId) focusChat(next, mouse);
                    }}
                    className={`${menuItem} text-[var(--txt)]`}
                  >
                    {c.archived ? "Unarchive" : "Archive"}
                  </button>
                )}
                <button
                  onClick={async () => {
                    setMenu(null);
                    trigger.current?.focus();
                    if (await confirmDialog(`Delete "${c.title}"?${streamingIds.includes(c.id) ? " It is still working and will be stopped." : ""} This can't be undone.`, { destructive: true, confirmLabel: "Delete" })) {
                      const next = nextChat(c.id);
                      onDelete([c.id]);
                      if (c.id !== activeId) focusChat(next);
                    }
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
  };

  return (
    <aside style={hidden ? { display: "none" } : { width: listWidth }} aria-label="Chat sidebar" className="chat-list relative pr-2 min-w-[220px] flex flex-col border-r border-[var(--bd-soft)] bg-[var(--sidebar)]">
      <div {...separator} aria-label="Resize chat list" className="pane-grip right-0" />
      <div data-tauri-drag-region className={`h-[var(--header-height)] shrink-0 flex items-center pr-2 ${IS_MAC ? "pl-11" : "pl-2"}`}>
        <SelectField variant="project" title="Project" className="flex-1" value={activeProjectId ?? ""}
          options={[
            { value: "", label: "All chats" },
            ...projects.map(project => ({ value: project.id, label: projectLabel(project, projects) })),
            { value: "__new__", label: "＋ New project…", action: true },
          ]}
          onChange={value => {
            if (value === "__new__") onNewProject();
            else onSelectProject(value || null);
          }}
        />
      </div>

      <nav ref={navRef} aria-label="Chats" className="flex-1 overflow-y-scroll pl-2 pb-4" onScroll={(e) => {
        if (!drawn.current.size || e.currentTarget.scrollTop >= e.currentTarget.clientHeight) return;
        drawn.current.clear();
        redraw();
      }}>
        {sections.filter((s) => s.key === "pinned").map(renderSection)}
        {routineRows.length > 0 && (
          <div>
            <GroupHeader label="Routines" needsInput={routineRows.some(({ runs }) => runs.some(needsInput))}
              unread={routineRows.reduce((n, { runs }) => n + runs.filter((c) => c.unread && c.id !== activeId).length, 0)} folded={routinesFolded} onToggle={toggleRoutines} />
            {!routinesFolded && <div className="space-y-0.5">
              {routineRows.map(({ routine, runs }) => {
                const activeHere = runs.some((x) => x.id === activeId);
                const faint = activeHere ? "text-[var(--selected-dim)]" : "text-[var(--txt-faint)]";
                const waiting = runs.some(needsInput);
                const running = !waiting && runs.some((x) => streamingIds.includes(x.id));
                return (
                  <button
                    key={routine.id}
                    className={`group flex h-7 w-full items-center rounded-lg pl-[var(--list-inset)] pr-2 text-left cursor-pointer transition-colors ${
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
                    <span dir="auto" className={`flex-1 truncate ${routine.enabled ? "" : faint}`}>{labels.get(routine.id) ?? routine.name}</span>
                    {waiting ? <span className="ml-1.5 shrink-0 text-xs font-medium text-[var(--txt)]">Needs input</span> : runs.length > 0 && (
                      <span className={`ml-1.5 flex shrink-0 items-center gap-1.5 text-xs ${faint}`}>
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
            <p>No chats here yet</p>
          </div>
        )}
      </nav>
      {selection.ids.length > 0 && <ChatSelection count={selection.ids.length} archived={allArchived} onArchive={() => void archiveSelected()} onDelete={() => void deleteSelected()} onClear={selection.clear} />}
      {notice}
    </aside>
  );
}
