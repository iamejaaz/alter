import { useEffect, useState } from "react";
import { IconClose } from "./Icons";

const HALF_FULL = 50;
const HOUR = 3_600_000;
const dismissed = new Map<string, number>();

export default function CompactHint({ chatId, percent, lastAt, onCompact }: {
  chatId: string; percent?: number | null; lastAt?: number; onCompact: () => void;
}) {
  const [, look] = useState(0);
  useEffect(() => {
    const again = () => look(n => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);
  const hours = lastAt ? Math.floor((Date.now() - lastAt) / HOUR) : 0;
  if (!percent || percent < HALF_FULL || hours < 1 || dismissed.get(chatId) === lastAt) return null;
  const days = Math.floor(hours / 24);
  const idle = days ? `${days} ${days === 1 ? "day" : "days"}` : `${hours} ${hours === 1 ? "hour" : "hours"}`;
  return (
    <div className="mb-2 flex items-center gap-2 rounded-lg bg-[var(--panel)] pl-3 pr-1.5 py-1.5 text-[0.8125rem] text-[var(--txt-dim)]">
      <span className="min-w-0 flex-1">Long chat, idle for {idle}. Compact it first so the next messages use fewer tokens.</span>
      <button type="button" className="shrink-0 font-medium text-[var(--txt)] hover:underline" onClick={onCompact}>Compact</button>
      <button type="button" className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--txt-faint)] transition-colors hover:bg-[var(--panel-2)] hover:text-[var(--txt)]" aria-label="Dismiss compact hint" onClick={() => { dismissed.set(chatId, lastAt!); look(n => n + 1); }}>
        <IconClose />
      </button>
    </div>
  );
}
