import { useEffect, useRef, useState } from "react";
import { homeDir } from "@tauri-apps/api/path";
import { IconChevronRight, IconClose } from "./Icons";
import { panelAction } from "./PanelClose";
import { Connector, Project, ProjectCommand, Routine, newId } from "../lib/store";
import { cleanFolder, emptyProject } from "../lib/chatProject";
import { pickFolder } from "../lib/tools";
import { confirmDialog, stopsText } from "../lib/confirm";
import { useReturnFocus } from "../lib/settingsForm";
import Row, { action, field } from "./SettingsRow";

interface Props {
  projects: Project[];
  routines: Routine[];
  connectors: Connector[];
  onChange: (projects: Project[]) => void;
  initialSelectedId?: string | null;
  onNewChat: (project: Project) => void;
}

function FolderField({ folder, save }: { folder: string; save: (folder: string) => void }) {
  const home = useRef("");
  const clean = () => {
    const next = cleanFolder(folder, home.current);
    if (next !== folder) save(next);
  };
  const latest = useRef(clean);
  latest.current = clean;
  useEffect(() => {
    void homeDir().then((dir) => { home.current = dir; }).catch(() => {});
    return () => latest.current();
  }, []);
  return (
    <input
      value={folder}
      onChange={(e) => save(e.target.value)}
      onBlur={clean}
      aria-label="Working folder"
      placeholder="/path/to/project"
      className={`${field} min-w-0 flex-1 font-mono`}
    />
  );
}

export default function ProjectsEditor({ projects, routines, connectors, onChange, initialSelectedId, onNewChat }: Props) {
  const [openId, setOpenId] = useState<string | null>(initialSelectedId ?? null);
  const editing = projects.find((p) => p.id === openId) ?? null;
  useReturnFocus(openId);

  const listed = useRef(projects);
  listed.current = projects;
  const upsert = (p: Project) => onChange(listed.current.map((x) => (x.id === p.id ? p : x)));
  const create = () => {
    const blank = projects.find(emptyProject);
    if (blank) return setOpenId(blank.id);
    const p: Project = { id: newId(), name: "New project" };
    onChange([...projects, p]);
    setOpenId(p.id);
  };
  const remove = async (p: Project) => {
    const left = projects.filter((x) => x.id !== p.id);
    const lost = [p.instructions && "instructions", (p.setup || p.commands?.length) && "commands"].filter(Boolean).join(" and ");
    const message = `Delete the project "${p.name}"? Its chats are kept.${lost && ` Its ${lost} are deleted.`}`
      + stopsText("routine", routines.filter((r) => r.enabled && r.projectId === p.id).map((r) => r.name), "place")
      + stopsText("connector", connectors.filter((c) => c.enabled && c.projectIds?.includes(p.id) && !left.some((x) => c.projectIds!.includes(x.id))).map((c) => c.name), "project");
    if (!(await confirmDialog(message, { confirmLabel: "Delete", destructive: true }))) return;
    onChange(left);
    setOpenId(null);
  };

  if (!editing)
    return (
      <div>
        <Row
          title="Projects"
          desc="A project groups chats under a working folder and shared instructions."
          control={
            <button data-new-item onClick={create} className={action}>
              New project
            </button>
          }
        />
        {projects.map((p) => (
          <button
            key={p.id}
            data-item={p.id}
            onClick={() => setOpenId(p.id)}
            className="group flex w-full items-center gap-6 border-b border-[var(--bd-soft)] py-3.5 text-left last:border-b-0"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-[var(--txt)]">{p.name.trim() || "New project"}</span>
              <span className="mt-0.5 block truncate font-mono text-xs text-[var(--txt-dim)]" title={p.folder}>
                {p.folder ?? "No folder"}
              </span>
            </span>
            <span aria-hidden className="shrink-0 text-[var(--txt-dim)] group-hover:text-[var(--txt)]"><IconChevronRight /></span>
          </button>
        ))}
        {!projects.length && <p className="py-8 text-center text-[0.8125rem] text-[var(--txt-dim)]">No projects yet.</p>}
      </div>
    );

  return (
    <div>
      <button
        onClick={() => setOpenId(null)}
        className="mt-1 flex min-h-7 items-center gap-1.5 text-sm text-[var(--txt-dim)] hover:text-[var(--txt)] transition-colors"
      >
        <span aria-hidden className="rotate-180"><IconChevronRight /></span> All projects
      </button>
      <Row
        title="Name"
        control={
          <input
            key={editing.id}
            aria-label="Project name"
            defaultValue={editing.name}
            autoFocus
            onFocus={(e) => editing.name === "New project" && e.target.select()}
            onChange={(e) => {
              const name = e.target.value.trim();
              if (name) upsert({ ...editing, name });
            }}
            onBlur={(e) => { e.target.value = editing.name || "New project"; }}
            className={field}
          />
        }
      />
      <Row title="Working folder" desc="Chats in this project run here, and the sidebar groups them under it.">
        <div className="flex gap-2">
          <FolderField key={editing.id} folder={editing.folder ?? ""} save={(folder) => upsert({ ...editing, folder: folder || undefined })} />
          <button
            onClick={async () => {
              try {
                const dir = await pickFolder();
                if (dir) upsert({ ...editing, folder: dir });
              } catch {}
            }}
            className={action}
          >
            Choose…
          </button>
        </div>
      </Row>
      <Row title="Instructions" desc="Added to every chat in this project.">
        <textarea
          value={editing.instructions ?? ""}
          onChange={(e) => upsert({ ...editing, instructions: e.target.value || undefined })}
          aria-label="Instructions"
          placeholder="This is the web app. Run the tests before you finish."
          className={`${field} h-32 resize-none leading-[1.5]`}
        />
      </Row>
      <Row title="Setup command" desc="Runs in the terminal of every new worktree of this project. $ALTER_SOURCE is the original folder, so you can copy files such as .env from it.">
        <input
          aria-label="Setup command"
          value={editing.setup ?? ""}
          onChange={(e) => upsert({ ...editing, setup: e.target.value || undefined })}
          placeholder={'npm install && cp "$ALTER_SOURCE/.env" .'}
          autoCapitalize="off" autoCorrect="off" spellCheck={false}
          className={`${field} font-mono`}
        />
      </Row>
      <Row
        title="Commands"
        desc="Buttons beside the project terminal, for example to start a server or run the tests."
        control={
          <button onClick={() => upsert({ ...editing, commands: [...(editing.commands ?? []), { id: newId(), name: "", command: "" }] })} className={action}>
            Add command
          </button>
        }
      >
        {!!editing.commands?.length && <div className="space-y-2">
          {editing.commands.map((item) => {
            const change = (next: Partial<ProjectCommand>) => upsert({ ...editing, commands: editing.commands!.map((x) => (x.id === item.id ? { ...x, ...next } : x)) });
            return (
              <div key={item.id} className="flex items-center gap-2">
                <div className="w-32 shrink-0">
                  <input aria-label="Command name" value={item.name} onChange={(e) => change({ name: e.target.value })} placeholder="Tests" className={field} />
                </div>
                <input aria-label="Command" value={item.command} onChange={(e) => change({ command: e.target.value })} placeholder="npm test"
                  autoCapitalize="off" autoCorrect="off" spellCheck={false} className={`${field} min-w-0 flex-1 font-mono`} />
                <button aria-label={`Remove command ${item.name || item.command}`} title="Remove command" className={panelAction}
                  onClick={() => upsert({ ...editing, commands: editing.commands!.filter((x) => x.id !== item.id) })}><IconClose /></button>
              </div>
            );
          })}
        </div>}
      </Row>
      <Row
        title="New chat"
        desc="Start a chat in this project."
        control={
          <button onClick={() => onNewChat(editing)} className={action}>
            New chat in this project
          </button>
        }
      />
      <Row
        title="Delete project"
        desc="Its chats are kept."
        control={
          <button onClick={() => void remove(editing)} className={`${action} text-[var(--danger)]`}>
            Delete
          </button>
        }
      />
    </div>
  );
}
