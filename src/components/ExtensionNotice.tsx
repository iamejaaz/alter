import { useEffect } from "react";
import { useExtensionLinked } from "../lib/extension";
import { IconClose } from "./Icons";

export default function ExtensionNotice({ onSetUp, onClose }: { onSetUp: () => void; onClose: () => void }) {
  const linked = useExtensionLinked();
  useEffect(() => { if (linked) onClose(); }, [linked]);
  return (
    <div className="mb-2 flex items-center gap-2 rounded-lg bg-[var(--panel)] pl-3 pr-1.5 py-1.5 text-[0.8125rem] text-[var(--txt-dim)]">
      <span role="status" className="min-w-0 flex-1">The Alter extension is not connected, so chats cannot use your browser.</span>
      <button type="button" className="shrink-0 font-medium text-[var(--txt)] hover:underline" onClick={onSetUp}>Set up</button>
      <button type="button" className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--txt-faint)] transition-colors hover:bg-[var(--panel-2)] hover:text-[var(--txt)]" aria-label="Dismiss extension notice" onClick={onClose}>
        <IconClose />
      </button>
    </div>
  );
}
