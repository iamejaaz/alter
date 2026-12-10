import React from "react";
import { IconArrowUp } from "./Icons";

export const field =
  "w-full rounded-lg bg-[var(--input)] border border-[var(--bd)] px-2.5 py-1.5 text-sm focus:outline-none focus:border-[var(--txt-faint)]";
export const action =
  "shrink-0 rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-1.5 text-sm text-[var(--txt)] hover:bg-[var(--panel-2)] disabled:opacity-40 transition-colors";

export const cancelAction =
  "rounded-lg border border-transparent px-3 py-1.5 text-sm text-[var(--txt-dim)] hover:bg-[var(--panel)] hover:text-[var(--txt)]";
export const segment = (selected: boolean) =>
  `h-7 rounded-md px-2 text-[0.8125rem] transition-colors ${selected ? "bg-[var(--panel-2)] text-[var(--txt)]" : "text-[var(--txt-dim)] hover:text-[var(--txt)]"}`;

export function SettingsBack({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onBack} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]">
      <span aria-hidden className="-rotate-90"><IconArrowUp /></span>
    </button>
  );
}

export function SettingsHeading({ children }: { children: React.ReactNode }) {
  return <h1 className="flex min-h-[calc(2rem+2px)] flex-1 items-center text-lg font-semibold text-[var(--txt)]">{children}</h1>;
}

export default function Row({
  title,
  desc,
  control,
  children,
}: {
  title: string;
  desc?: React.ReactNode;
  control?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="border-b border-[var(--bd-soft)] py-4 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="min-w-0 flex-[1_1_10rem] [overflow-wrap:anywhere]">
          <p className="text-sm font-medium text-[var(--txt)]">{title}</p>
          {desc && <p className="mt-0.5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">{desc}</p>}
        </div>
        {control && <div className="min-w-0 max-w-full has-[>input]:flex-[2_1_20rem] has-[>span>input[role=combobox]]:flex-[2_1_20rem] [&>*]:max-w-full">{control}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}
