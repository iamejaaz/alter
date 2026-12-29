import { useEffect, useRef, useState } from "react";
import { anyChanged, isChanged, keysLabel, keysOf, setShortcut, shortcutGroups, shortcutLabel, shortcutProblem, useShortcuts, type ShortcutId } from "../lib/shortcuts";
import { focusNear } from "../lib/focusNear";
import { IS_MAC } from "../lib/store";
import { action } from "./SettingsRow";

const mod = IS_MAC ? "⌘" : "Ctrl+";
const enter = IS_MAC ? "↩" : "Enter";
const fixed: [string, string][] = [
  ["Send the message", enter],
  ["New line in the message", `${IS_MAC ? "⇧" : "Shift+"}${enter}`],
  ["Start a new chat in the background, or Send and Queue the other way", `${mod}${enter}`],
  ["Bring back an earlier message, in an empty box", "↑"],
  ["Stop the task", "Esc"],
  ["Undo an archive, snooze or move", `${mod}Z`],
  ["Select several chats", `${mod}click`],
  ["Text size", `${mod}+  ${mod}−  ${mod}0`],
];
const key = "min-h-7 min-w-14 rounded-md border px-2 py-0.5 text-center text-[0.8125rem] tabular-nums";

function Recorder({ id, label, onProblem }: { id: ShortcutId; label: string; onProblem: (text: string) => void }) {
  const [listening, setListening] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!listening) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat || e.isComposing) return;
      const keys = keysOf(e);
      if (!keys) return;
      if (keys === "escape") return setListening(false);
      const clear = keys === "backspace" || keys === "delete";
      const problem = clear ? "" : shortcutProblem(id, keys);
      onProblem(problem);
      if (problem) return;
      setShortcut(id, clear ? "" : id === "jump" ? keys.slice(0, -1) + "1" : keys);
      setListening(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [listening, id]);
  const text = shortcutLabel(id);
  return (
    <button ref={button} type="button" aria-label={listening ? `Press keys for ${label}` : `${label}: ${text || "not set"}. Change`}
      onClick={() => { onProblem(""); setListening(!listening); button.current?.focus(); }} onBlur={() => setListening(false)}
      title={listening ? "Escape cancels, Backspace removes the shortcut" : "Change"}
      className={`${key} ${listening ? "border-[var(--txt-dim)] bg-[var(--panel-2)] text-[var(--txt-dim)]" : `border-[var(--bd)] bg-[var(--panel)] hover:bg-[var(--panel-2)] ${text ? "text-[var(--txt)]" : "text-[var(--txt-faint)]"}`}`}>
      {listening ? "Press keys…" : text || "Not set"}
    </button>
  );
}

export default function ShortcutsPage() {
  useShortcuts();
  const [problem, setProblem] = useState<{ id: string; text: string }>();
  const row = "flex min-h-10 items-center gap-3 border-b border-[var(--bd-soft)] py-1.5 text-sm last:border-b-0";
  const heading = "mb-1 mt-6 text-[0.8125rem] font-medium text-[var(--txt-dim)]";
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">Select the keys of an action, then press new ones. Backspace removes them.</p>
        {anyChanged() && <button type="button" className={action} onClick={event => { const refocus = focusNear(event.currentTarget); setProblem(undefined); setShortcut("all"); refocus(); }}>Reset all</button>}
      </div>
      {shortcutGroups.map(group => (
        <section key={group.name} aria-label={group.name}>
          <h2 className={heading}>{group.name}</h2>
          {group.items.map(item => (
            <div key={item.id} className="border-b border-[var(--bd-soft)] last:border-b-0">
              <div className="flex min-h-10 items-center gap-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1">{item.label}</span>
                {isChanged(item.id) && (
                  <button type="button" aria-label={`Reset ${item.label}`} title={item.keys ? `Back to ${keysLabel(item.keys)}` : "Back to not set"} onClick={event => {
                    const refocus = focusNear(event.currentTarget);
                    const text = item.keys ? shortcutProblem(item.id, item.keys) : "";
                    setProblem(text ? { id: item.id, text } : undefined);
                    if (!text) setShortcut(item.id);
                    refocus();
                  }} className="rounded-md px-1.5 py-0.5 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]">Reset</button>
                )}
                <Recorder id={item.id} label={item.label} onProblem={text => setProblem(text ? { id: item.id, text } : undefined)} />
              </div>
              {problem?.id === item.id && <p role="alert" className="pb-2 text-right text-[0.8125rem] text-[var(--danger)]">{problem.text}</p>}
            </div>
          ))}
        </section>
      ))}
      <section aria-label="Always the same">
        <h2 className={heading}>Always the same</h2>
        {fixed.map(([label, keys]) => (
          <div key={label} className={row}>
            <span className="min-w-0 flex-1">{label}</span>
            <kbd className={`${key} border-transparent font-[inherit] text-[var(--txt-dim)]`}>{keys}</kbd>
          </div>
        ))}
      </section>
    </div>
  );
}
