import { invoke } from "@tauri-apps/api/core";
import { useRemote } from "../lib/remote";

const action = "shrink-0 rounded-md px-2 py-1 font-medium text-[var(--txt)] transition-colors hover:bg-[var(--panel-2)]";

export default function RemoteLine({ onOpen, onError }: { onOpen: () => void; onError: (text: string) => void }) {
  const phones = useRemote()?.phones.filter(p => p.connected) ?? [];
  if (!phones.length) return null;
  return (
    <div role="status" className="flex items-center gap-1 border-b border-[var(--bd-soft)] bg-[var(--panel)] px-4 py-1 text-xs text-[var(--txt-dim)]">
      <span className="min-w-0 flex-1 truncate">{phones.map(p => p.name).join(" and ")} {phones.length > 1 ? "are" : "is"} using Alter now.</span>
      <button className={action} onClick={onOpen}>See phones</button>
      <button className={action} onClick={() => void invoke("remote_switch", { on: false }).catch(e => onError(String(e)))}>Turn off</button>
    </div>
  );
}
