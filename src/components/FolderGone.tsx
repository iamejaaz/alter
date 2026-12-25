import { useState } from "react";

export default function FolderGone({ folder, worktree, onChoose, onCheck }: {
  folder: string; worktree: boolean; onChoose: () => void; onCheck: () => Promise<boolean>;
}) {
  const [checked, setChecked] = useState(false);
  return (
    <div role="status" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-2 text-[0.8125rem]">
      <div className="min-w-0 flex-[1_1_14rem]">
        <p>{worktree ? "This chat’s worktree was moved or deleted." : "This chat’s folder was moved or deleted."}{checked && " It is still missing."}</p>
        <p className="truncate text-xs text-[var(--txt-dim)]" title={folder}>{folder}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button type="button" className="rounded-lg px-2 py-1 hover:bg-[var(--panel-2)]" onClick={() => void onCheck().then(setChecked)}>Check again</button>
        <button type="button" className="rounded-lg bg-[var(--txt)] px-2 py-1 text-[var(--bg)]" onClick={onChoose}>Choose folder</button>
      </div>
    </div>
  );
}
