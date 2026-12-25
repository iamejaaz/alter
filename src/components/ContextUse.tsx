import { fmtTokens } from "../lib/models";
import { costText, type contextUse } from "../lib/context";

type Use = ReturnType<typeof contextUse>;
const tone = (pct: number | null) => pct != null && pct >= 80 ? "text-[var(--warn)]" : "text-[var(--txt-faint)]";

export function ContextPercent({ use }: { use: Use }) {
  return <span className={`shrink-0 tabular-nums ${tone(use.pct)}`} title={`${use.pct}% of the context is used`}>{use.pct}%</span>;
}

export function ContextRows({ use, cost }: { use: Use; cost?: number }) {
  return (
    <>
      <div className="model-option border-t border-[var(--bd-soft)]"><span>Context</span><span
        className={`ml-1 min-w-0 pr-2 text-right text-xs tabular-nums ${tone(use.pct)}`}
        title={use.window ? `${use.used.toLocaleString()} of ${use.window.toLocaleString()} context tokens` : "Context tokens"}
      >
        {use.read ? "" : "~"}
        {fmtTokens(use.used)}
        {use.window && ` / ${fmtTokens(use.window)}`}
        {use.pct != null && ` (${use.pct}%)`}
      </span></div>
      {!!cost && (
        <div className="model-option"><span>Cost</span><span
          className="ml-1 min-w-0 pr-2 text-right text-xs tabular-nums text-[var(--txt-faint)]"
          title="What Claude Code says this chat would cost at API prices. With a Claude plan you do not pay this amount."
        >
          {costText(cost)} at API prices
        </span></div>
      )}
    </>
  );
}
