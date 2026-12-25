import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { IconChevronRight } from "./Icons";
import { segment } from "./SettingsRow";

interface Used { day: string; agent: "claude" | "codex"; model: string; input: number; output: number; cached: number }

const SHOWN = 8;
let lastRun = 0;
const short = (n: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
const total = (list: Used[], key: "input" | "output" | "cached") => list.reduce((sum, u) => sum + u[key], 0);
const fresh = (list: Used[]) => total(list, "input") + total(list, "output");
const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });

function lastDays(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const day = new Date();
    day.setDate(day.getDate() - (count - 1 - i));
    return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  });
}

function History({ used }: { used: Used[] }) {
  const [count, setCount] = useState(7);
  const [picked, setPicked] = useState<string | null>(null);
  const pointer = useRef("");
  const pick = (e: React.PointerEvent, day: string) => {
    const at = `${e.clientX},${e.clientY}`;
    if (pointer.current && pointer.current !== at) setPicked(day);
    pointer.current = at;
  };
  const days = lastDays(count);
  const shown = used.filter((u) => days.includes(u.day));
  const perDay = days.map((day) => ({ day, list: shown.filter((u) => u.day === day) }));
  const most = Math.max(...perDay.map((d) => fresh(d.list)));
  const focus = perDay.find((d) => d.day === picked);
  const models = [...new Set(shown.map((u) => `${u.agent}|${u.model}`))]
    .map((key) => ({ key, name: key.slice(key.indexOf("|") + 1), list: shown.filter((u) => `${u.agent}|${u.model}` === key) }))
    .sort((a, b) => fresh(b.list) - fresh(a.list));
  const rest = models.slice(SHOWN).flatMap((m) => m.list);
  const rows = [...models.slice(0, SHOWN), ...(rest.length ? [{ key: "other", name: "Other models", list: rest }] : [])];
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <p aria-live="polite" className="min-w-0 text-[0.8125rem] tabular-nums text-[var(--txt-dim)]">
          {focus ? `${dayLabel(focus.day)}: ` : `Last ${count} days: `}
          <span className="text-[var(--txt)]">{short(fresh(focus?.list ?? shown))} tokens</span>
        </p>
        <div role="group" aria-label="Period" className="flex shrink-0 gap-0.5 rounded-lg border border-[var(--bd)] p-0.5">
          {[7, 30].map((n) => (
            <button key={n} type="button" aria-pressed={count === n} onClick={() => { setCount(n); setPicked(null); }} className={segment(count === n)}>{n} days</button>
          ))}
        </div>
      </div>
      {!shown.length ? <p className="py-6 text-center text-[0.8125rem] text-[var(--txt-dim)]">Nothing in the last {count} days.</p> : <>
        <div aria-hidden className="mt-3 flex h-28 items-stretch gap-[2px] border-b border-[var(--bd)]" onPointerLeave={() => setPicked(null)}>
          {perDay.map(({ day, list }) => (
            <div key={day} data-day={day} onPointerMove={(e) => pick(e, day)} className="flex min-w-0 flex-1 items-end justify-center">
              <span className={`block w-full max-w-6 rounded-t-[4px] ${picked === day ? "bg-[var(--txt)]" : "bg-[var(--txt-dim)]"}`}
                style={{ height: fresh(list) ? `max(2px, ${(fresh(list) / most) * 100}%)` : 0 }} />
            </div>
          ))}
        </div>
        <div aria-hidden className="mt-1 flex justify-between text-xs text-[var(--txt-dim)]">
          <span>{dayLabel(days[0])}</span><span>Today</span>
        </div>
        <table className="sr-only">
          <caption>Tokens by day</caption>
          <tbody>{perDay.map(({ day, list }) => <tr key={day}><th scope="row">{dayLabel(day)}</th><td>{fresh(list).toLocaleString()}</td></tr>)}</tbody>
        </table>
        <table className="mt-4 w-full text-[0.8125rem] tabular-nums">
          <caption className="sr-only">Tokens by model</caption>
          <thead className="text-xs text-[var(--txt-dim)]">
            <tr>{["Model", "Input", "Output", "Cached"].map((name, i) => <th key={name} scope="col" className={`pb-1 font-normal ${i ? "pl-3 text-right" : "text-left"}`}>{name}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map(({ key, name, list }) => (
              <tr key={key}>
                <th scope="row" className="max-w-0 truncate py-1 text-left font-normal" style={{ width: "100%" }} title={name}>{name}</th>
                {(["input", "output", "cached"] as const).map((k) => (
                  <td key={k} className={`whitespace-nowrap py-1 pl-3 text-right ${k === "cached" ? "text-[var(--txt-dim)]" : ""}`} title={total(list, k).toLocaleString()}>{short(total(list, k))}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </>}
    </>
  );
}

export default function TokenHistory() {
  const [open, setOpen] = useState(false);
  const [used, setUsed] = useState<Used[] | null>(null);
  const [progress, setProgress] = useState(0);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    if (!open) return;
    let current = true;
    running.current = true;
    setFailed(false);
    const run = lastRun = Math.max(Date.now(), lastRun + 2);
    const channel = new Channel<[number, number]>();
    channel.onmessage = ([done, all]) => { if (current && all) setProgress(Math.floor((done / all) * 100)); };
    void invoke<Used[]>("usage_history", { run, progress: channel }).then(
      (list) => { if (current) setUsed(list ?? []); },
      () => { if (current) setFailed(true); },
    ).finally(() => { if (current) running.current = false; });
    return () => {
      current = false;
      if (running.current) void invoke("usage_history_stop", { run }).catch(() => {});
    };
  }, [open]);
  return (
    <div className="mt-4 border-t border-[var(--bd-soft)] pt-2">
      <h3>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-9 w-full items-center gap-1.5 text-left text-sm font-medium">
          Tokens used
          <span aria-hidden className={`text-[var(--txt-faint)] ${open ? "rotate-90" : ""}`}><IconChevronRight /></span>
        </button>
      </h3>
      {open && (used ? <History used={used} />
        : <p role="status" className="py-2 text-[0.8125rem] text-[var(--txt-dim)]">{failed ? "Could not count the tokens. Close this and try again." : `Counting…${progress ? ` ${progress}%` : ""} The first time can take a minute.`}</p>)}
      {open && used && <p className="mt-3 text-xs leading-5 text-[var(--txt-dim)]">
        Counted on this computer from the logs of Claude Code and Codex, also for work outside Alter. API connections are not included.
      </p>}
    </div>
  );
}
