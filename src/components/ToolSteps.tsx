import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { stepSummary } from "../lib/activity";
import type { Step } from "../lib/steps";
import type { Settings } from "../lib/store";
import { CopyIconButton } from "./CopyButton";
import { IconChevronRight } from "./Icons";

const workedFor = (ms: number) => {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `${sec} s`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

function StepLine({ step, open, onToggle }: { step: Step; open: boolean; onToggle: () => void }) {
  if (!step.output) return <>{step.text}</>;
  if (step.thought) return (
    <button type="button" aria-expanded={open} aria-label="Thought" onClick={onToggle}
      className={`block w-full rounded text-left hover:text-[var(--txt)] ${open ? "whitespace-pre-wrap" : "truncate"}`}>
      {open ? step.output : `Thought: ${step.output.replace(/\s+/g, " ").slice(0, 200)}`}
    </button>
  );
  return (
    <>
      <button type="button" aria-expanded={open} onClick={onToggle} title={open ? "Hide output" : "Show output"}
        className="group/step inline rounded text-left align-top hover:text-[var(--txt)]">
        {step.text}
        <span aria-hidden className={`ml-1 inline-block align-middle transition-transform ${open ? "rotate-90" : "opacity-60 group-hover/step:opacity-100"}`}><IconChevronRight /></span>
      </button>
      {open && (
        <div className="group relative my-1">
          <pre tabIndex={0} aria-label="Output" className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-[var(--panel)] py-2 pl-3 pr-9 font-mono text-xs leading-[1.5] text-[var(--txt)]">{step.output}</pre>
          <span className="absolute right-1 top-1"><CopyIconButton text={step.output} label="Copy output" /></span>
        </div>
      )}
    </>
  );
}

type Props = { steps: Step[]; live: boolean; view?: Settings["activity"]; start?: number; end?: number };

const sameSteps = (a: Step[], b: Step[]) => a.length === b.length &&
  a.every((step, i) => step.text === b[i].text && step.output === b[i].output && step.thought === b[i].thought);

function ToolSteps({ steps, live, view, start, end }: Props) {
  const [toggled, setToggled] = useState<boolean>();
  const expanded = toggled ?? view === "open";
  const [limit, setLimit] = useState(50);
  const [open, setOpen] = useState<number[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    if (expanded && live && following.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [expanded, live, steps]);
  const showEarlier = () => {
    const el = box.current;
    if (!el) return;
    const below = el.scrollHeight - el.scrollTop;
    flushSync(() => setLimit(limit + 50));
    el.scrollTop = el.scrollHeight - below;
  };
  const work = useMemo(() => steps.filter(step => !step.thought), [steps]);
  const count = work.length;
  const summary = useMemo(() => {
    if (!count) return "Thinking";
    if (!live && start && end && end > start) return `Worked for ${workedFor(end - start)}, ${count} ${count === 1 ? "step" : "steps"}`;
    const completed = (live ? work.slice(0, -1) : work).map(step => step.text);
    return completed.length ? stepSummary(completed) : "Show activity";
  }, [live, work, count, start, end]);
  if (!steps.length) return null;
  const asked = work.filter(step => step.text.startsWith("Asked: "));
  if (view === "hidden" && !asked.length) return null;
  const first = Math.max(0, steps.length - limit);
  let number = steps.slice(0, first).filter(step => !step.thought).length;
  return (
    <div className="text-[0.8125rem] leading-[1.5] text-[var(--txt-dim)]">
      {view !== "hidden" && <button
        aria-expanded={expanded}
        aria-label={!count ? (expanded ? "Hide thinking" : "Show thinking") : live ? (expanded ? "Hide steps" : "Show steps") : `${count} ${count === 1 ? "step" : "steps"}`}
        onClick={() => { following.current = true; setToggled(!expanded); }}
        className="flex w-full min-w-0 items-center gap-2 rounded-md py-1 text-left hover:text-[var(--txt)]"
      >
        <span className="truncate">{summary}</span>
        <span className={`shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`}><IconChevronRight /></span>
      </button>}
      {expanded && view !== "hidden" && (
        <div ref={box} onScroll={e => { const el = e.currentTarget; following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20; }}
          className={`ml-2 mt-1 overflow-y-auto overscroll-contain border-l border-[var(--bd)] pl-4 ${open.length ? "max-h-[60vh]" : "max-h-56"}`}>
          {first > 0 && <button className="mb-2 hover:underline" onClick={showEarlier}>Show earlier steps</button>}
          {!count ? <div className="space-y-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{steps.map((step, i) => <p key={i}>{step.output}</p>)}</div> : <ol className="list-outside list-decimal space-y-1 pl-6 marker:text-[var(--txt-faint)]">
            {steps.slice(first).map((step, i) => {
              const at = first + i;
              return (
                <li key={at} value={step.thought ? undefined : ++number} className={`break-words [overflow-wrap:anywhere] ${step.thought ? "list-none" : "whitespace-pre-wrap"}`}>
                  <StepLine step={step} open={open.includes(at)} onToggle={() => {
                    following.current = false;
                    setOpen(list => list.includes(at) ? list.filter(n => n !== at) : [...list, at]);
                  }} />
                </li>
              );
            })}
          </ol>}
        </div>
      )}
      {(!expanded || view === "hidden") && asked.map((step, i) => <p key={i} className="whitespace-pre-wrap break-words py-0.5 [overflow-wrap:anywhere]">{step.text}</p>)}
    </div>
  );
}

export default memo(ToolSteps, (a, b) => a.live === b.live && a.view === b.view && a.start === b.start && a.end === b.end && sameSteps(a.steps, b.steps));
