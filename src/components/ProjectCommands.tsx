import { useState } from "react";
import { projectShellBusy, runInProjectShell, type ProjectShell } from "../lib/projectShell";
import type { ProjectCommand } from "../lib/store";

export default function ProjectCommands({ chatKey, cwd, commands, onRun }: { chatKey: string; cwd: string; commands?: ProjectCommand[]; onRun: (shell: ProjectShell) => void }) {
  const [note, setNote] = useState("");
  const ready = commands?.filter(item => item.command.trim());
  if (!ready?.length) return null;
  const run = async (item: ProjectCommand) => {
    if (await projectShellBusy(chatKey)) return setNote("A program is running in the terminal. Stop it first, then try again.");
    setNote("");
    onRun(runInProjectShell(chatKey, cwd, item.command.trim()));
  };
  return (
    <div className="border-b border-[var(--bd-soft)] px-3 py-2">
      <div role="group" aria-label="Project commands" className="flex max-h-20 flex-wrap gap-1.5 overflow-y-auto">
        {ready.map(item => (
          <button key={item.id} title={item.command} onClick={() => void run(item)}
            className="max-w-full truncate rounded-lg border border-[var(--bd)] px-2 py-1 text-xs text-[var(--txt)] hover:bg-[var(--panel-2)]">{item.name.trim() || item.command}</button>
        ))}
      </div>
      {note && <p role="status" className="pt-1.5 text-xs text-[var(--txt-dim)]">{note}</p>}
    </div>
  );
}
