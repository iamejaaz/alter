import { cancelAction } from "./SettingsRow";
import PanelClose from "./PanelClose";
import { IconClose } from "./Icons";
import CopyButton from "./CopyButton";
import { useMemo, useRef, useState } from "react";
import { focusNear } from "../lib/focusNear";
import { useDialogFocus } from "../lib/dialogFocus";
import { confirmDiscard } from "../lib/settingsForm";

const PROMPT = `I am moving to another assistant and want to take my context with me. List everything you have stored or learned about me from our past conversations.

Cover all of these, in my own words where you can:
1. Instructions I gave you about how to respond: tone, format, style, things to always or never do.
2. Personal details: name, location, job, family, interests.
3. Projects, goals and recurring topics.
4. Tools, languages and frameworks I use.
5. Preferences and corrections I made to your behaviour.
6. Anything else you have stored about me.

Put the whole list in one code block, one fact per line, each line starting with "- ". Do not summarise, group or leave anything out. After the code block, say whether that is the complete set.`;

const MAX_ITEMS = 200;
const MAX_LEN = 400;

const newBlock = /^\s*(?:[-*•+]\s|[-*_=]{3,}$|\d+[.)]\s|#+\s|[>|]|```|~~~|\[[^\]]*\]\s*[-:])|^[^\s:][^:]{0,39}:$/;

const innerHeading = /^[^\s:\p{Ll}][^:]{0,39}:\**$/u;

function joinWrapped(lines: string[], bullet: RegExp) {
  const width = Math.max(40, ...lines.map((line) => line.trimEnd().length));
  const out: string[] = [];
  let last = "";
  let inset = 0;
  const rows = lines.map((l) => l.trimEnd());
  for (const [i, line] of rows.entries()) {
    const text = line.trimStart();
    const deeper = line.length - text.length > inset;
    const heading = deeper && innerHeading.test(text) && bullet.test(rows.slice(i + 1).find(Boolean) ?? "");
    const wrapped = last && line && !heading && !newBlock.test(deeper ? line : text)
      && (deeper || (/^\p{Ll}/u.test(text) && !/[.!?:]$/.test(last) && last.length + 1 + text.split(/\s/)[0].length > width));
    if (wrapped) out[out.length - 1] += ` ${text}`;
    else {
      out.push(line);
      inset = line.length - text.length;
    }
    last = wrapped || bullet.test(line) ? line : "";
  }
  return out;
}

export function parseMemories(raw: string, existing: string[]) {
  const fenced = raw.match(/```[^\n]*\n([\s\S]*?)```/g);
  const text = fenced ? fenced.map((b) => b.replace(/```[^\n]*\n|```/g, "")).join("\n") : raw;
  const seen = new Set(existing.map((e) => e.trim().toLowerCase()));
  const out: string[] = [];
  let left = 0;
  const bullet = /^\s*[-*•]\s.*[\p{L}\p{N}]/u;
  const lines = joinWrapped(text.split("\n"), bullet).filter((line) => line.trim());
  const listed = lines.some((line) => bullet.test(line));
  const facts = listed ? lines.filter((line, i) => bullet.test(line) || (/^\s*\d+[.)]\s/.test(line) && !bullet.test(lines[i + 1] ?? ""))) : lines;
  for (const line of facts) {
    const t = line
      .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")
      .replace(/^\[[^\]]*\]\s*[-:]?\s*/, "")
      .replace(/(^|[\s(])\*\*(?=[^\s/*])((?:[^*]|\*(?!\*))*?[^\s*])\*\*(?=[\s).,:;!?]|$)/g, "$1$2")
      .trim();
    if (t.length < (listed ? 1 : 4) || /^#+\s|^[A-Za-z ]{1,40}:$/.test(t)) continue;
    const key = (t.length > MAX_LEN ? t.slice(0, MAX_LEN - 1) + "…" : t).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (out.length >= MAX_ITEMS) left++;
    else out.push(t.length > MAX_LEN ? t.slice(0, MAX_LEN - 1) + "…" : t);
  }
  return { found: out, left };
}

interface Props {
  existing: string[];
  onImport: (texts: string[]) => void;
  onClose: () => void;
}

export default function MemoryImport({ existing, onImport, onClose }: Props) {
  const [raw, setRaw] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  const leave = async () => {
    if (raw.trim()) {
      setAsking(true);
      if (!await confirmDiscard("import")) return setAsking(false);
    }
    onClose();
  };
  useDialogFocus(box, !asking, () => void leave());
  const [dropped, setDropped] = useState<string[]>([]);
  const { found, left } = useMemo(() => parseMemories(raw, existing), [raw, existing]);
  const items = found.filter((t) => !dropped.includes(t));
  const btn = "rounded-lg border border-[var(--bd)] px-3 py-1.5 text-sm text-[var(--txt)] hover:bg-[var(--panel-2)] disabled:opacity-40 transition-colors";

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60" onClick={() => !raw.trim() && onClose()}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label="Import memory"
        className="flex max-h-[85vh] w-[560px] max-w-[92vw] flex-col rounded-xl border border-[var(--bd)] bg-[var(--modal)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 pt-4">
          <h2 className="text-sm font-semibold text-[var(--txt)]">Import memory</h2>
          <PanelClose label="Close" onClose={() => void leave()} />
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[0.8125rem] text-[var(--txt)]">1. Paste this prompt into the other assistant</p>
              <CopyButton text={PROMPT} label="Copy prompt" className={btn} />
            </div>
            <pre className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap rounded-lg bg-[var(--input)] px-3 py-2 text-xs leading-snug text-[var(--txt-dim)]">{PROMPT}</pre>
          </div>
          <div>
            <p className="text-[0.8125rem] text-[var(--txt)]">2. Paste its answer here</p>
            <textarea
              value={raw}
              onChange={(e) => {
                setRaw(e.target.value);
              }}
              rows={5}
              aria-label="Answer from the other assistant"
              placeholder="- Prefers short answers&#10;- Works on Frappe Framework"
              className="mt-2 w-full resize-none rounded-lg border border-[var(--bd)] bg-[var(--input)] px-3 py-2 font-mono text-[0.8125rem] focus:border-[var(--txt-faint)] focus:outline-none"
            />
          </div>
          {raw.trim() && (
            <div>
              <p className="text-[0.8125rem] text-[var(--txt)]">
                3. Check what will be added
                <span className="ml-2 text-[var(--txt-dim)]">
                  {items.length ? `${items.length} new` : "nothing new found"}
                </span>
              </p>
              {left > 0 && <p className="mt-1 text-xs text-[var(--txt-dim)]">{left} more {left === 1 ? "is" : "are"} left out. Import these, then paste the same answer again.</p>}
              <div className="mt-2">
                {items.map((t) => (
                  <div key={t} className="flex items-start gap-2 border-b border-[var(--bd-soft)] py-1.5 text-[0.8125rem] text-[var(--txt-dim)] last:border-b-0">
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t}</span>
                    <button
                      onClick={event => { const refocus = focusNear(event.currentTarget); setDropped((d) => [...d, t]); refocus(); }}
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
                      title="Leave this one out"
                      aria-label="Leave this one out"
                    >
                      <IconClose />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[var(--bd-soft)] px-5 py-3">
          <button onClick={() => void leave()} className={cancelAction}>
            Cancel
          </button>
          <button onClick={() => onImport(items)} disabled={!items.length} className={`${btn} bg-[var(--panel-2)]`}>
            {items.length ? `Add ${items.length} ${items.length === 1 ? "memory" : "memories"}` : "Add memories"}
          </button>
        </div>
      </div>
    </div>
  );
}
