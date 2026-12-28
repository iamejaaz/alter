import { invoke } from "@tauri-apps/api/core";
import type { Conversation } from "../lib/store";

const REASONS: Record<string, string> = {
  cyber: "cyber security",
  bio: "biology",
  frontier_llm: "AI model development",
};
const VERIFY = "https://support.claude.com/en/articles/14604842-cyber-verification-program";
const button = "min-h-7 rounded-lg border border-[var(--bd)] px-3 py-1 text-[0.8125rem] hover:bg-[var(--panel-2)]";

export default function ModelSwitchNotice({ change, label, onBack, onKeep }: {
  change: NonNullable<Conversation["modelSwitch"]>;
  label: (id: string) => string;
  onBack: () => void;
  onKeep: () => void;
}) {
  const from = label(change.from);
  const to = label(change.to);
  const reason = change.category && REASONS[change.category];
  return (
    <div role="status" className="rounded-xl border border-[var(--bd)] bg-[var(--panel)] px-4 py-3 text-[0.8125rem]">
      <p className="font-medium">Claude switched this chat from {from} to {to}</p>
      <p className="mt-1 text-[var(--txt-dim)]">
        Its safety check flagged a message{reason ? ` as ${reason}` : ""}. This can also happen with genuine work.
        If you go back to {from}, it may switch again.
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="button" className={button} onClick={onBack}>Go back to {from}</button>
        <button type="button" className={button} onClick={onKeep}>Keep {to}</button>
        {change.category === "cyber" && (
          <button type="button" className="min-h-7 px-1 underline" onClick={() => void invoke("open_external", { url: VERIFY })}>Get verified for security work</button>
        )}
      </div>
    </div>
  );
}
