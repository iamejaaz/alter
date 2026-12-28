import { useEffect } from "react";
import { useExtension } from "../lib/extension";
import { IconClose } from "./Icons";

export default function ExtensionNotice({ onSetUp, onBuiltIn, onClose }: { onSetUp: () => void; onBuiltIn?: () => void; onClose: () => void }) {
  const { connected } = useExtension();
  useEffect(() => { if (connected) onClose(); }, [connected]);
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-[var(--panel)] pl-3 pr-1.5 py-1.5 text-[0.8125rem] text-[var(--txt-dim)]">
      <span role="status" className="min-w-64 flex-1">The Alter extension is not connected, so chats cannot use your browser.</span>
      <button type="button" className="shrink-0 font-medium text-[var(--txt)] hover:underline" onClick={onSetUp}>Set up the extension</button>
      {onBuiltIn && <button type="button" className="shrink-0 font-medium text-[var(--txt)] hover:underline" onClick={() => { onBuiltIn(); onClose(); }}>Use Alter’s browser</button>}
      <button type="button" className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--txt-faint)] transition-colors hover:bg-[var(--panel-2)] hover:text-[var(--txt)]" aria-label="Dismiss extension notice" onClick={onClose}>
        <IconClose />
      </button>
    </div>
  );
}
