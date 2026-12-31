import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { composing } from "../lib/escape";
import { isShortcut, shortcutHint } from "../lib/shortcuts";
import { ToolAsk } from "../lib/api";
import { alsoTrue, askTitle, cardText, describe, fileChanges, placeNote, plainText, str } from "../lib/askText";
import { deletesFiles, forcePushes } from "../lib/tools";
import { IconClose } from "./Icons";
import Markdown from "./Markdown";

type Answer = Record<string, unknown>;

type Line = { sign: " " | "-" | "+"; text: string; file?: boolean };

const MAX_DIFF_STEPS = 1000;

function lineDiff(a: string[], b: string[]): Line[] {
  const max = Math.min(a.length + b.length, MAX_DIFF_STEPS);
  const reach = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  const down = (row: Int32Array, mid: number, d: number, k: number) => k === -d || (k !== d && row[mid + k - 1] < row[mid + k + 1]);
  let steps = -1;
  for (let d = 0; d <= max && steps < 0; d++) {
    trace.push(reach.slice(max - d, max + d + 3));
    for (let k = -d; k <= d; k += 2) {
      let x = down(reach, max + 1, d, k) ? reach[max + 1 + k + 1] : reach[max + 1 + k - 1] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      reach[max + 1 + k] = x;
      if (x >= a.length && x - k >= b.length) {
        steps = d;
        break;
      }
    }
  }
  if (steps < 0) return [...a.map((text) => ({ sign: "-" as const, text })), ...b.map((text) => ({ sign: "+" as const, text }))];
  const kept: [number, number][] = [];
  let x = a.length;
  let y = b.length;
  for (let d = steps; d >= 0; d--) {
    const row = trace[d];
    const k = x - y;
    const from = down(row, d + 1, d, k) ? k + 1 : k - 1;
    const fromX = d ? row[d + 1 + from] : 0;
    const fromY = d ? fromX - from : 0;
    while (x > fromX && y > fromY) kept.push([--x, --y]);
    x = fromX;
    y = fromY;
  }
  const lines: Line[] = [];
  let i = 0;
  let j = 0;
  for (const [m, n] of [...kept.reverse(), [a.length, b.length]]) {
    while (i < m) lines.push({ sign: "-", text: a[i++] });
    while (j < n) lines.push({ sign: "+", text: b[j++] });
    if (m < a.length) lines.push({ sign: " ", text: a[m] });
    i = m + 1;
    j = n + 1;
  }
  return lines;
}

function foldUnchanged(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (let i = 0; i < lines.length; ) {
    let end = i;
    while (end < lines.length && lines[end].sign === " ") end++;
    if (end - i > 5) out.push(...lines.slice(i, i + 2), { sign: " ", text: `⋯ ${end - i - 4} unchanged lines` }, ...lines.slice(end - 2, end));
    else out.push(...lines.slice(i, end));
    if (end < lines.length) out.push(lines[end]);
    i = end + 1;
  }
  return out;
}

export function diffLines(before: string, after: string): Line[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return [
    ...a.slice(Math.max(0, head - 2), head).map((text) => ({ sign: " " as const, text })),
    ...foldUnchanged(lineDiff(a.slice(head, a.length - tail), b.slice(head, b.length - tail))),
    ...a.slice(a.length - tail, a.length - tail + 2).map((text) => ({ sign: " " as const, text })),
  ];
}

function changeLines({ kind, diff }: { kind: string; diff: string }): Line[] {
  const lines = diff.replace(/\n$/, "").split("\n");
  if (kind === "add" || kind === "delete") return lines.map((text) => ({ sign: kind === "add" ? "+" : "-", text }));
  return lines.map((text) => {
    const sign = text[0];
    return sign === "+" || sign === "-" || sign === " " ? { sign, text: text.slice(1) } : { sign: " ", text };
  });
}

function editDiff(ask: ToolAsk): Line[] | null {
  const i = ask.input;
  if (["Edit", "Write"].includes(ask.tool) && Array.isArray(i.changes)) {
    const changes = fileChanges(ask);
    return changes.flatMap((c) => [
      ...(changes.length > 1 ? [c.path + (c.kind === "add" ? " (new)" : c.kind === "delete" ? " (deleted)" : ""), c.kind !== "delete" && placeNote(ask, c.to || c.path, c.path)]
        .flatMap((text) => text ? [{ sign: " " as const, text, file: true }] : []) : []),
      ...(c.diff ? changeLines(c) : []),
    ]);
  }
  if (ask.tool === "Edit") return diffLines(str(i.old_string), str(i.new_string));
  if (ask.tool === "MultiEdit" && Array.isArray(i.edits))
    return (i.edits as Record<string, unknown>[]).flatMap((e, k) => [
      ...(k ? [{ sign: " " as const, text: "⋯" }] : []),
      ...diffLines(str(e.old_string), str(e.new_string)),
    ]);
  if (ask.tool === "NotebookEdit" && str(i.new_source)) return str(i.new_source).split("\n").map((text) => ({ sign: "+" as const, text }));
  if (ask.tool === "Write" && str(i.content)) return str(i.content).split("\n").map((text) => ({ sign: "+" as const, text }));
  return null;
}

const UNSEEN = /[\u061C\u115F\u1160\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\u2800\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;

export function Diff({ lines }: { lines: Line[] }) {
  const box = useRef<HTMLPreElement>(null);
  const [more, setMore] = useState(false);
  const measure = () => {
    const el = box.current;
    setMore(!!el && el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  };
  useLayoutEffect(measure, [lines]);
  return (
    <>
    <pre ref={box} onScroll={measure} className="mt-1.5 max-h-72 overflow-auto rounded-md bg-[var(--bg)] py-1.5 font-mono text-[0.8125rem] leading-[1.45]">
      {lines.map((l, k) => (
        <div
          key={k}
          className={`whitespace-pre-wrap break-words px-2 ${
            l.sign === "-" ? "bg-red-500/10 text-[var(--danger)]" : l.sign === "+" ? "bg-green-500/10 text-[var(--ok)]" : l.file ? "font-medium text-[var(--txt)]" : "text-[var(--txt-faint)]"
          }`}
        >
          {!l.file && <span className="mr-2 select-none opacity-60">{l.sign}</span>}
          {(l.file ? cardText(l.text) : l.text.replace(UNSEEN, plainText)) || " "}
        </div>
      ))}
    </pre>
    {more && <p className="mt-1 text-xs text-[var(--txt-dim)]">There is more below. Scroll to see it.</p>}
    </>
  );
}

const RULE_LABEL: Record<string, string> = {
  addRules: "Always allow in this chat",
  setMode: "Allow all edits",
  addDirectories: "Allow this folder",
};

const LOCAL_SCOPE: Record<string, string> = {
  Bash: "every command in this chat, except risky ones",
  Edit: "every file edit in this chat",
  Write: "every file write in this chat",
};

function ruleScope(ask: ToolAsk, rule: Record<string, unknown>): string {
  if (ask.engine === "codex") {
    if (rule.type !== "addRules" || ask.elicitation || ask.moreRights) return "";
    return ask.tool === "Bash" ? "this exact command" : fileChanges(ask).length > 1 ? "these files" : "this file";
  }
  if (rule.type === "addDirectories" && Array.isArray(rule.directories)) return rule.directories.join(", ");
  if (rule.type !== "addRules") return "";
  if (ask.engine === "local") return LOCAL_SCOPE[ask.tool] ?? `every use of ${ask.tool} in this chat`;
  if (!Array.isArray(rule.rules)) return "";
  const starts: string[] = [];
  const others: string[] = [];
  for (const { toolName, ruleContent } of rule.rules as { toolName?: string; ruleContent?: string }[]) {
    const command = toolName === "Bash" || toolName === "PowerShell";
    const prefix = command && ruleContent?.match(/^(.+?)(?::| )\*$/s)?.[1];
    if (prefix) starts.push(prefix);
    else if (!ruleContent) others.push(command ? "every command" : `every use of ${toolName}`);
    else if (!command) others.push(`${toolName} ${ruleContent}`);
    else others.push(ruleContent.trim() === str(ask.input.command).trim() ? "this exact command" : `exactly ${ruleContent}`);
  }
  return [...(starts.length ? [`commands that start with ${starts.join(" or ")}`] : []), ...others].join(", and ");
}

const primary = "min-h-8 rounded-md border border-transparent bg-[var(--txt)] px-2.5 py-1 text-[0.8125rem] font-medium text-[var(--bg)] disabled:opacity-50 aria-disabled:opacity-50";
const plain = "min-h-8 rounded-md border border-[var(--bd)] px-2.5 py-1 text-[0.8125rem] text-[var(--txt)] hover:bg-[var(--panel-2)] aria-disabled:opacity-50";

const ALLOW_PAUSE = 400;
let paused = false;
const pauseWatchers = new Set<() => void>();
const watchPause = (changed: () => void) => (pauseWatchers.add(changed), () => { pauseWatchers.delete(changed); });
function setPaused(on: boolean) {
  paused = on;
  pauseWatchers.forEach((changed) => changed());
}

function Permission({ ask, folder, first, onAnswer }: { ask: ToolAsk; folder?: string | null; first: boolean; onAnswer: (a: Answer) => void }) {
  const waiting = useSyncExternalStore(watchPause, () => paused);
  const allow = (more?: Answer) => {
    if (waiting) return;
    setPaused(true);
    setTimeout(setPaused, ALLOW_PAUSE, false);
    onAnswer({ behavior: "allow", updatedInput: ask.input, ...more });
  };
  const d = describe(ask);
  const command = ask.tool === "Bash" ? d.detail : "";
  const purpose = str(ask.input.description).trim() || ask.description?.trim();
  const deletes = deletesFiles(command);
  const profiling = /(?:^|\s)--cpu-prof(?:\s|$)/.test(command);
  const forced = forcePushes(command);
  const keys = first && !deletes && !forced;
  const answer = useRef(onAnswer);
  answer.current = onAnswer;
  useEffect(() => {
    if (!keys) return;
    const ready = Date.now() + 800;
    const onKey = (e: KeyboardEvent) => {
      const allow = isShortcut(e, "allow");
      if (e.repeat || composing(e) || (!allow && !isShortcut(e, "deny"))) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (Date.now() < ready) return;
      answer.current(allow ? { behavior: "allow", updatedInput: ask.input } : { behavior: "deny", message: "The user denied this action." });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [keys, ask]);
  const hint = (id: "allow" | "deny") => keys ? shortcutHint(id) : undefined;
  const edits = ["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(ask.tool);
  const diff = editDiff(ask);
  const links = Object.keys(ask.places ?? {});
  const linked = links.length > 0 && (d.detail ? placeNote(ask, links[0], d.detail)
    : links.length > 1 ? `${links.length} of these files go through a link. The real place is below each name.`
    : "1 of these files goes through a link. The real place is below its name.");
  const plan = ask.tool === "ExitPlanMode";
  const [allLines, setAllLines] = useState(false);
  const long = (ask.tool === "Write" || ask.engine === "codex") && !!diff && diff.length > 400;
  const [changes, setChanges] = useDraft<string | undefined>(ask, "changes", undefined);
  const detail = useRef<HTMLPreElement>(null);
  const [cut, setCut] = useState(false);
  const [allDetail, setAllDetail] = useState(false);
  useLayoutEffect(() => {
    const el = detail.current;
    if (!el) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [d.detail]);
  const rules = forced || ask.moreRights ? [] : ask.suggestions.filter((s) => RULE_LABEL[str(s.type)] && (edits || s.type !== "setMode")).slice(0, 2);
  return (
    <>
      <p className="text-sm text-[var(--txt)]">{cardText(askTitle(ask))}</p>
      {command && purpose && !command.startsWith(purpose.replace(/…$/, "")) && (
        <p className="mt-1 break-words text-sm text-[var(--txt-dim)]">{cardText(purpose, true)}</p>
      )}
      {deletes && (
        <p className="mt-1 text-sm text-[var(--txt-dim)]">
          {profiling ? "This measures where the program spends time. It also tries to delete files." : "This command tries to remove files."}
          {/\/\*/.test(command) && " The * can select multiple files for deletion."}
        </p>
      )}
      {forced && <p className="mt-1 text-sm text-[var(--txt-dim)]">This is a force push. It can replace commits that are already on the remote.</p>}
      {plan && d.detail && <div className="mt-1.5 rounded-md bg-[var(--bg)] px-3 py-2 text-sm"><Markdown text={d.detail} /></div>}
      {d.caption && <p className="mt-1 break-words text-sm text-[var(--txt-dim)]">{cardText(d.caption, true)}</p>}
      {!plan && d.detail && (
        <pre
          ref={detail}
          className={`mt-1.5 ${allDetail ? "shrink-0" : cut ? "max-h-40 min-h-20" : "max-h-40 shrink-0"} overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--bg)] px-2 py-1.5 text-[0.8125rem] text-[var(--txt-dim)] ${
            d.mono ? "font-mono" : "font-sans"
          }`}
        >
          {cardText(d.detail, !d.mono || /^mcp__(?!tabs__)/.test(ask.tool))}
        </pre>
      )}
      {!plan && cut && !allDetail && (
        <p className="mt-1 flex items-center gap-2 text-xs text-[var(--txt-dim)]">
          There is more below.
          <button className="underline hover:text-[var(--txt)]" onClick={() => setAllDetail(true)}>Show all</button>
        </p>
      )}
      {alsoTrue(ask, folder).map((line) => <p key={line} className="mt-1 shrink-0 break-words text-sm text-[var(--txt)]">{cardText(line)}.</p>)}
      {linked && <p className="mt-1 shrink-0 break-words text-sm text-[var(--txt)]">{cardText(linked)}</p>}
      {diff && diff.length > 0 && <Diff lines={long && !allLines ? diff.slice(0, 400) : diff} />}
      {long && !allLines && (
        <p className="mt-1 flex items-center gap-2 text-xs text-[var(--txt-dim)]">
          First 400 of {diff.length.toLocaleString()} lines.
          <button className="underline hover:text-[var(--txt)]" onClick={() => setAllLines(true)}>Show all lines</button>
        </p>
      )}
      {!command && ask.engine === "local" && ask.description && <p className="mt-1 text-xs text-[var(--txt-faint)]">{ask.description}</p>}
      {changes !== undefined && (
        <textarea autoFocus rows={3} aria-label="Changes to the plan" placeholder="What should change?" value={changes}
          onChange={(e) => setChanges(e.target.value)}
          className="mt-2 w-full shrink-0 resize-y rounded-md border border-[var(--bd)] bg-transparent px-2.5 py-1.5 text-sm text-[var(--txt)] placeholder:text-[var(--txt-faint)] focus:border-[var(--txt-faint)] focus:outline-none" />
      )}
      {changes === undefined && rules.map((s, k) => {
        const scope = ruleScope(ask, s);
        return scope && <p key={k} title={scope} className="mt-1.5 shrink-0 break-words text-xs text-[var(--txt-dim)]">{s.type === "addDirectories" ? "Allow this folder" : "Always allow"} covers {cardText(scope)}.</p>;
      })}
      <div className="sticky -bottom-2.5 -mb-2.5 flex flex-wrap items-center gap-1.5 bg-[var(--bg)] bg-[linear-gradient(var(--panel),var(--panel))] pb-2.5 pt-2">
        {changes !== undefined ? (
          <>
            <button className={primary} disabled={!changes.trim()}
              onClick={() => onAnswer({ behavior: "deny", message: `The user wants changes to this plan before you start: ${changes.trim()}` })}>
              Send changes
            </button>
            <button className={plain} onClick={() => setChanges(undefined)}>Back</button>
          </>
        ) : <>
        <button className={primary} aria-disabled={waiting} title={hint("allow")} onClick={() => allow()}>
          {plan ? "Start" : "Allow once"}
        </button>
        {plan && <button className={plain} onClick={() => setChanges("")}>Ask for changes</button>}
        {rules.map((s, k) => (
          <button
            key={k}
            className={plain}
            aria-disabled={waiting}
            title={ask.engine === "codex" && s.type === "setMode" ? "Stops asking for edits inside this folder" : "Stops asking for this in this chat"}
            onClick={() => allow({ updatedPermissions: [{ ...s, destination: "session" }] })}
          >
            {RULE_LABEL[str(s.type)]}
          </button>
        ))}
        <button className={plain} title={hint("deny")} onClick={() => onAnswer({ behavior: "deny", message: "The user denied this action." })}>
          {plan ? "Reject" : "Deny"}
        </button>
        </>}
      </div>
    </>
  );
}

const SKIPPED = "Skipped. Use your best judgment and say what you assumed.";

const drafts = new WeakMap<ToolAsk, Record<string, unknown>>();

function useDraft<T>(ask: ToolAsk, name: string, first: T) {
  const [value, set] = useState<T>(() => (drafts.get(ask)?.[name] as T | undefined) ?? first);
  useEffect(() => { drafts.set(ask, { ...drafts.get(ask), [name]: value }); }, [ask, name, value]);
  return [value, set] as const;
}

function Questions({ ask, onAnswer }: { ask: ToolAsk; onAnswer: (a: Answer) => void }) {
  const qs = ask.questions ?? [];
  const moved = useRef(false);
  const [at, setAt] = useDraft(ask, "at", 0);
  const [picked, setPicked] = useDraft<Record<string, string[]>>(ask, "picked", {});
  const [other, setOther] = useDraft<Record<string, string>>(ask, "other", {});
  const q = qs[at];
  const last = at === qs.length - 1;
  const value = (key: string, p = picked, o = other) => [...(p[key] ?? []), ...(o[key]?.trim() ? [o[key].trim()] : [])].join(", ");
  const go = (to: number) => {
    moved.current = true;
    setAt(to);
  };
  const finish = (p: Record<string, string[]>, o: Record<string, string>) => {
    if (!last) return go(at + 1);
    const answers: Record<string, string> = {};
    for (const x of qs) answers[x.question] = value(x.question, p, o) || SKIPPED;
    if (qs.every((x) => answers[x.question] === SKIPPED)) return onAnswer({ behavior: "deny", message: "The user skipped every question. Use your best judgment and say what you assumed." });
    onAnswer({ behavior: "allow", updatedInput: { ...ask.input, answers } });
  };
  const advance = (p = picked, o = other) => {
    if (value(q.question, p, o)) finish(p, o);
  };
  const skip = () => {
    const p = { ...picked, [q.question]: [] };
    const o = { ...other, [q.question]: "" };
    setPicked(p);
    setOther(o);
    finish(p, o);
  };
  if (!q) return null;
  return (
    <>
      {qs.length > 1 && (
        <p className="mb-1 text-xs text-[var(--txt-faint)]">
          Question {at + 1} of {qs.length}
        </p>
      )}
      <p className="text-sm text-[var(--txt)]">{q.question}</p>
      {q.multiSelect && <p className="text-xs text-[var(--txt-faint)]">Choose one or more</p>}
      <div className="mt-1.5 flex min-h-20 flex-col gap-1 overflow-y-auto overscroll-contain [&>*]:shrink-0">
        {q.options.map((o) => {
          const on = (picked[q.question] ?? []).includes(o.label);
          return (
            <button
              key={o.label}
              aria-pressed={on}
              onClick={() => {
                const cur = picked[q.question] ?? [];
                const next = { ...picked, [q.question]: q.multiSelect ? (on ? cur.filter((x) => x !== o.label) : [...cur, o.label]) : [o.label] };
                setPicked(next);
                if (q.multiSelect) return;
                const typed = { ...other, [q.question]: "" };
                setOther(typed);
                if (last && qs.length > 1) return;
                advance(next, typed);
              }}
              className={`rounded-md border px-2.5 py-1.5 text-left text-[0.8125rem] transition-colors ${
                on ? "border-[var(--txt-dim)] bg-[var(--panel-2)] text-[var(--txt)]" : "border-[var(--bd-soft)] text-[var(--txt)] hover:bg-[var(--panel-2)]"
              }`}
            >
              {on && <span aria-hidden="true">✓ </span>}{o.label}
              {o.description && <span className="block text-xs text-[var(--txt-faint)]">{o.description}</span>}
            </button>
          );
        })}
        <input
          key={q.question}
          aria-label={`Other answer to: ${q.question}`}
          autoFocus={moved.current}
          value={other[q.question] ?? ""}
          onChange={(e) => {
            setOther((x) => ({ ...x, [q.question]: e.target.value }));
            if (!q.multiSelect) setPicked((p) => ({ ...p, [q.question]: [] }));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !composing(e.nativeEvent)) advance();
          }}
          placeholder="Something else…"
          className="rounded-md border border-[var(--bd-soft)] bg-transparent px-2.5 py-1.5 text-[0.8125rem] text-[var(--txt)] placeholder:text-[var(--txt-faint)] focus:border-[var(--txt-faint)] focus:outline-none"
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button className={primary} disabled={!value(q.question)} onClick={() => advance()}>
          {last ? qs.length > 1 ? "Send answers" : "Send answer" : "Next"}
        </button>
        {at > 0 && (
          <button className={plain} onClick={() => go(at - 1)}>
            Back
          </button>
        )}
        <button className={plain} onClick={skip}>
          Skip
        </button>
      </div>
    </>
  );
}

export default function AskCard({ ask, folder, first, nextTitle, onAnswer, onLeave }: {
  ask: ToolAsk;
  folder?: string | null;
  first: boolean;
  nextTitle?: string;
  onAnswer: (a: Answer, advance: boolean) => void;
  onLeave: () => void;
}) {
  const [advance, setAdvance] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const send = (answer: Answer) => {
    const el = card.current;
    const focused = el?.contains(document.activeElement);
    const next = el?.nextElementSibling ?? el?.previousElementSibling;
    const leaving = !!nextTitle && advance;
    onAnswer(answer, leaving);
    if (focused && !leaving) requestAnimationFrame(() => next instanceof HTMLElement ? next.focus() : onLeave());
  };
  return (
    <div ref={card} tabIndex={-1} role="group" aria-label={ask.questions?.length ? "Question" : askTitle(ask)} className="flex flex-col only:max-h-[55vh] overflow-y-auto overscroll-contain break-words rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-2.5 focus:outline-none focus-visible:border-[var(--txt-faint)]">
      {nextTitle && (
        <label className="mb-2 flex items-center gap-2 text-[length:var(--type-meta)] text-[var(--txt-dim)]">
          <input type="checkbox" checked={advance} onChange={e => setAdvance(e.target.checked)} />
          <span className="truncate" title={nextTitle}>Send and next · {nextTitle}</span>
        </label>
      )}
      {ask.questions?.length ? <Questions ask={ask} onAnswer={send} /> : <Permission ask={ask} folder={folder} first={first} onAnswer={send} />}
    </div>
  );
}

export function OpenQuestion({ title, options, onAnswer, onClose }: { title: string; options: string[]; onAnswer: (option: string) => void; onClose: () => void }) {
  return (
    <div role="group" aria-label="Question" className="mb-2 flex items-start gap-1.5 rounded-lg border border-[var(--bd)] bg-[var(--panel)] py-2.5 pl-3 pr-1.5">
      <div className="max-h-40 min-w-0 flex-1 overflow-y-auto overscroll-contain break-words">
        <p className="text-sm text-[var(--txt)]">{title}</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {options.map(option => <button key={option} type="button" className={`${plain} max-w-full text-left`} onClick={() => onAnswer(option)}>{option}</button>)}
        </div>
      </div>
      <button type="button" onClick={onClose} className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]" title="Dismiss"><IconClose /></button>
    </div>
  );
}
