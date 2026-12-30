import { IS_MAC } from "../lib/store";

export default function RunningSend({ answers, canSend, queueFirst, waiting, onSend }: { answers: boolean; waiting: string; canSend: boolean; queueFirst: boolean; onSend: (later: boolean) => void }) {
  const other = IS_MAC ? "⌘ Enter" : "Ctrl+Enter";
  const button = (later: boolean) => {
    const first = answers || !canSend || later === queueFirst;
    const [name, label, title] = answers ? ["Answer", "Answer the question", "Send as the answer to the question"] : later
      ? ["Queue", "Queue", "Send after this turn finishes"]
      : ["Send", "Send while running", "Send without stopping work"];
    return (
      <button key={name} type="button" onClick={() => onSend(later)} aria-label={label} disabled={!!waiting} title={waiting || `${title} (${first ? "Enter" : other})`}
        className={`composer-send h-8 shrink-0 rounded-lg px-2.5 text-[0.8125rem] hover:bg-[var(--panel-2)] disabled:opacity-40 ${first ? "font-medium text-[var(--txt)]" : "composer-extra text-[var(--txt-dim)] hover:text-[var(--txt)]"}`}>{name}</button>
    );
  };
  return <>{canSend && !answers ? [button(!queueFirst), button(queueFirst)] : button(true)}</>;
}
