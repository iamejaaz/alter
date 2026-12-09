import type { SelectHTMLAttributes } from "react";
import { Chevron } from "./Icons";

type Props = SelectHTMLAttributes<HTMLSelectElement> & {
  compact?: boolean;
};

export default function SelectField({ compact, className = "", ...props }: Props) {
  return (
    <span className={`relative block min-w-0 ${className}`}>
      <select
        {...props}
        className={`block w-full cursor-pointer appearance-none truncate rounded-lg border border-[var(--bd)] bg-[var(--input)] pr-7 focus:border-[var(--txt-faint)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--txt-dim)] ${compact ? "h-8 pl-2 text-[0.8125rem]" : "py-1.5 pl-2.5 text-sm"}`}
      />
      <Chevron field={!compact} />
    </span>
  );
}
