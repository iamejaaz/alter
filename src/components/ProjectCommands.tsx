import { runInProjectShell, type ProjectShell } from "../lib/projectShell";
import type { ProjectCommand } from "../lib/store";

export default function ProjectCommands({ chatKey, cwd, commands, onRun }: { chatKey: string; cwd: string; commands?: ProjectCommand[]; onRun: (shell: ProjectShell) => void }) {
  const ready = commands?.filter(item => item.command.trim());
  if (!ready?.length) return null;
  return (
    <div role="group" aria-label="Project commands" className="flex max-h-24 shrink-0 flex-wrap gap-1.5 overflow-y-auto border-b border-[var(--bd-soft)] px-3 py-2">
      {ready.map(item => (
        <button key={item.id} title={item.command} onClick={() => void runInProjectShell(chatKey, cwd, item.command.trim()).then(onRun)}
          className="max-w-full truncate rounded-lg border border-[var(--bd)] px-2 py-1 text-xs text-[var(--txt)] hover:bg-[var(--panel-2)]">{item.name.trim() || item.command}</button>
      ))}
    </div>
  );
}
