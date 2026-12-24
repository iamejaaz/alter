import { useLayoutEffect, useRef } from "react";
import { Chevron, IconFolder } from "./Icons";
import "../../extension/choice.js";
import "../../extension/choice.css";

type Option = { value: string; label: string; description?: string; disabled?: boolean; action?: boolean };

interface Props {
  value: string;
  options: Option[];
  onChange: (value: string) => void;
  title: string;
  className?: string;
  variant?: "field" | "compact" | "composer" | "project";
  placeholder?: string;
  showAllOnOpen?: boolean;
  note?: string;
  detail?: string;
  tooltip?: string;
}

declare global {
  function attachAlterChoice(
    trigger: HTMLElement,
    read: () => Pick<Props, "options" | "value" | "showAllOnOpen" | "note">,
    pick: (value: string) => void,
  ): () => void;
}

const styles = {
  field: "border border-[var(--bd)] bg-[var(--input)] py-1.5 pl-[calc(0.625rem+1px)] pr-7 text-sm",
  compact: "border border-[var(--bd)] bg-[var(--input)] h-8 pl-[calc(0.5rem+1px)] pr-6 text-[0.8125rem]",
  composer: "h-8 pl-2 pr-5 font-medium text-[var(--txt-dim)] hover:text-[var(--txt)]",
  project: "h-8 pl-2 pr-6 text-sm font-medium text-[var(--txt)]",
};

export default function SelectField(props: Props) {
  const { value, options, title, className = "", variant = "field", placeholder, detail, tooltip } = props;
  const root = useRef<HTMLSpanElement>(null);
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  useLayoutEffect(() => {
    const trigger = root.current!.querySelector<HTMLElement>("button, input")!;
    return attachAlterChoice(trigger, () => latest.current, next => latest.current.onChange(next));
  }, [placeholder, title]);

  const label = options.find(option => option.value === value)?.label ?? options[0]?.label;
  return (
    <span ref={root} className={`relative block min-w-0 ${className}`}>
      {placeholder ? (
        <input aria-label={title} placeholder={placeholder} value={value} autoComplete="off"
          onChange={event => props.onChange(event.target.value)}
          className={`w-full rounded-lg font-mono focus:outline-none focus:border-[var(--txt-faint)] ${styles.field}`} />
      ) : (
        <button type="button" title={tooltip ?? title} aria-label={title} disabled={!options.length}
          className={`relative flex w-full min-w-0 items-center gap-2 rounded-lg text-left hover:bg-[var(--panel-2)] aria-expanded:bg-[var(--panel-2)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--txt-dim)] ${styles[variant]}`}>
          {variant === "project" && <span className="flex w-4 shrink-0 justify-center text-[var(--txt-dim)] [&_svg]:h-4 [&_svg]:w-4"><IconFolder /></span>}
          <span className={detail ? "max-w-full shrink-0 truncate" : "truncate"}>{label}</span>
          {detail && <span className="truncate text-[var(--txt-faint)]">{detail}</span>}
          <Chevron field={variant === "field"} />
        </button>
      )}
    </span>
  );
}
