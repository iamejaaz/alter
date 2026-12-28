import { Fragment, useEffect } from "react";
import { baseName } from "../lib/chatProject";
import type { Mention } from "../lib/mentions";
import { mouseMoved } from "../lib/mouse";

const headings = { model: "Hand the task to", session: "Claude Code sessions", file: "Files", chat: "Chats", project: "Projects" };
const shortFolder = (path: string) => path.replace(/^\/Users\/[^/]+/, "~");

function row(m: Mention) {
  if (m.kind === "session") return { key: `s${m.peer.pid}`, name: m.peer.name, detail: shortFolder(m.peer.cwd) };
  if (m.kind === "model") return { key: `m${m.model.name}`, name: m.model.name.includes(":") ? `${m.model.label} · ${m.model.detail}` : m.model.label, detail: `@${m.model.name}` };
  if (m.kind === "chat") return { key: `c${m.chat.id}`, name: m.chat.title, detail: m.chat.folder ? baseName(m.chat.folder) : "" };
  if (m.kind === "project") return { key: `p${m.project.id}`, name: m.project.name, detail: shortFolder(m.project.folder ?? "") };
  const folder = m.path.endsWith("/");
  const name = baseName(m.path);
  return { key: `f${m.path}`, name: folder ? name + "/" : name, detail: m.path.slice(0, m.path.length - name.length - (folder ? 1 : 0)).replace(/\/$/, "") };
}

export const mentionKey = (m: Mention) => row(m).key;

export default function MentionMenu({ options, selected, empty, onHover, onPick }: {
  options: Mention[];
  selected: number;
  empty: string;
  onHover: (key: string) => void;
  onPick: (mention: Mention) => void;
}) {
  const highlighted = options[selected] && mentionKey(options[selected]);
  useEffect(() => {
    document.getElementById(`composer-mention-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [selected, highlighted]);
  return (
    <div id="composer-mentions" role="listbox" aria-label="Mentions" className="absolute inset-x-0 bottom-full z-30 mb-2 max-h-[min(18rem,42vh)] overflow-y-auto rounded-xl border border-[var(--bd)] bg-[var(--modal)] py-1 shadow-xl">
      {options.map((m, k) => {
        const { key, name, detail } = row(m);
        return (
          <Fragment key={key}>
            {options[k - 1]?.kind !== m.kind && (
              <div aria-hidden="true" className="px-3 pb-0.5 pt-1.5 text-xs text-[var(--txt-faint)]">{headings[m.kind]}</div>
            )}
            <button
              id={`composer-mention-${k}`}
              role="option"
              aria-selected={k === selected}
              onMouseMove={() => { if (mouseMoved() && k !== selected) onHover(key); }}
              onClick={() => onPick(m)}
              className={`flex w-full items-center gap-3 px-3 py-1.5 text-left transition-colors ${k === selected ? "bg-[var(--panel-2)]" : "hover:bg-[var(--panel)]"}`}
            >
              {m.kind === "session" && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${m.peer.status === "busy" ? "bg-amber-400" : "bg-green-500"}`} />}
              <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-[var(--txt)]">{name}</span>
              {m.kind === "session" && m.peer.routeId && <span className="shrink-0 text-xs text-[var(--txt-faint)]">PID {m.peer.pid}</span>}
              <span title={detail} className="max-w-[55%] truncate font-mono text-xs text-[var(--txt-faint)]">{detail}</span>
            </button>
          </Fragment>
        );
      })}
      {!options.length && <p className="px-3 py-2 text-[0.8125rem] text-[var(--txt-faint)]">{empty}</p>}
    </div>
  );
}
