import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { UsageReading } from "../lib/api";
import type { Conversation } from "../lib/store";
import PanelClose from "./PanelClose";
import TokenHistory from "./TokenHistory";

const timestamp = (time: number) => new Date(time).toLocaleString(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

type Provider = { name: string; reading?: UsageReading; refresh?: () => Promise<void> };

export function ProviderLimits({ name, reading, refresh }: Provider) {
  const [now, setNow] = useState(Date.now);
  const [check, setCheck] = useState<"checking" | "failed" | null>(null);
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (!latest.current || (reading && Date.now() - reading.readAt < 60_000)) return;
    let current = true;
    setCheck("checking");
    void latest.current().then(() => null, () => "failed" as const).then(next => { if (current) setCheck(next); });
    return () => { current = false; };
  }, []);
  useEffect(() => {
    const resets = [reading?.session?.resetsAt, reading?.weekly?.resetsAt]
      .filter((time): time is number => time !== undefined && time > now);
    if (!resets.length) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.min(...resets) - Date.now(), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [now, reading]);
  return (
    <section className="pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-medium">{name}</h3>
        <span role="status" className="text-xs text-[var(--txt-dim)]">{check === "checking" ? "Checking…" : reading ? `${check ? "Could not check now. " : ""}Read ${timestamp(reading.readAt)}` : check ? "Could not check now" : "No reading yet"}</span>
      </div>
      {reading && (
        <dl className="mt-2 space-y-2 text-[0.8125rem]">
          {(["session", "weekly"] as const).map(key => {
            const limit = reading[key];
            return (
              <div key={key} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <dt className="text-[var(--txt-dim)]">{key === "session" ? "5 hours" : "Weekly"}</dt>
                <dd className="text-right tabular-nums">
                  {!limit ? "No reading yet" : limit.resetsAt !== undefined && limit.resetsAt <= now
                    ? "Reset. Waiting for a new reading."
                    : <>{limit.percent}% used{limit.resetsAt && (
                      <span className="text-[var(--txt-dim)]"> · Resets {timestamp(limit.resetsAt)}</span>
                    )}</>}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
}

function ApiTokens({ model, tokens, readAt }: NonNullable<Conversation["httpUsage"]>) {
  return (
    <section className="pt-4">
      <h3 className="break-words text-sm font-medium">{model}</h3>
      <p className="mt-1 text-xs text-[var(--txt-dim)]">Last request in this chat · {timestamp(readAt)}</p>
      <dl className="mt-3 space-y-2 text-[0.8125rem]">
        {(["input", "output", "cached"] as const).map(key => tokens[key] !== undefined && (
          <div key={key} className="flex justify-between gap-3">
            <dt className="text-[var(--txt-dim)]">{{ input: "Input tokens", output: "Output tokens", cached: "Cached input tokens" }[key]}</dt>
            <dd className="tabular-nums">{tokens[key].toLocaleString()}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default function UsageDialog({ providers, apiUsage, onClose }: { providers: Provider[]; apiUsage?: Conversation["httpUsage"]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby="usage-title"
      onKeyDown={e => e.stopPropagation()}
      onClose={onClose}
      onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}
      className="m-auto max-h-[88vh] w-[28rem] max-w-[92vw] overflow-y-auto rounded-2xl border border-[var(--bd)] bg-[var(--modal)] p-0 text-[var(--txt)] shadow-2xl backdrop:bg-black/50"
    >
      <div className="p-5">
        <div className="flex items-center justify-between">
          <h2 id="usage-title" className="font-semibold">Usage</h2>
          <PanelClose label="Close usage" onClose={() => dialog.current?.close()} />
        </div>
        {apiUsage && <ApiTokens {...apiUsage} />}
        {providers.map(provider => <ProviderLimits key={provider.name} {...provider} />)}
        {providers.length > 0 && (
          <p className="mt-3 text-xs leading-5 text-[var(--txt-dim)]">Alter checks the limits when you open this window and during chats. Checking uses none of your limit.</p>
        )}
        {!providers.length && !apiUsage && (
          <p className="mt-3 text-sm text-[var(--txt-dim)]">Usage limits are unavailable for this connection.</p>
        )}
        <TokenHistory />
      </div>
    </dialog>
  );
}
