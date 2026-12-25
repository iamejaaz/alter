import { IS_MAC } from "../lib/store";

export default function RunningSend({ canSend, queueFirst, onSend }: { canSend: boolean; queueFirst: boolean; onSend: (later: boolean) => void }) {
  const other = IS_MAC ? "⌘ Enter" : "Ctrl+Enter";
  const button = (later: boolean) => {
    const first = !canSend || later === queueFirst;
    const [name, label, title] = later
      ? ["Queue", "Queue", "Send after this turn finishes"]
      : ["Send", "Send while running", "Send without stopping work"];
    return (
      <button key={name} type="button" onClick={() => onSend(later)} aria-label={label} title={`${title} (${first ? "Enter" : other})`}
        className={`h-8 shrink-0 rounded-md px-1.5 text-[0.8125rem] hover:bg-[var(--panel-2)] ${first ? "font-medium text-[var(--txt)]" : "text-[var(--txt-dim)] hover:text-[var(--txt)]"}`}>{name}</button>
    );
  };
  return <>{canSend ? [button(!queueFirst), button(queueFirst)] : button(true)}</>;
}
