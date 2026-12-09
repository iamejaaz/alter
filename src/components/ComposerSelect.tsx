import { Chevron } from "./Icons";

interface Props {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string; group?: string }[];
  title?: string;
  fixedWidth?: boolean;
}

// A native <select> that is only as wide as its selected label: the invisible
// span sets the grid cell's width and the select stretches over it.
export default function ComposerSelect({ value, onChange, options, title, fixedWidth }: Props) {
  const label = options.find((o) => o.value === value)?.label ?? options[0]?.label ?? "";
  return (
    <div className={`relative inline-block min-w-0 max-w-[220px] ${fixedWidth ? "shrink-0" : ""}`}>
      <span className="invisible block h-7 truncate whitespace-nowrap px-2 pr-5 leading-7 font-medium">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        title={title}
        aria-label={title}
        className="absolute inset-0 h-full w-full min-w-0 appearance-none truncate bg-transparent rounded-lg hover:bg-[var(--panel-2)] px-2 pr-5 font-medium text-[var(--txt-dim)] hover:text-[var(--txt)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--txt-dim)] cursor-pointer transition-colors"
      >
        {options
          .filter((o) => !o.group)
          .map((o) => (
            <option key={o.value} value={o.value} className="bg-[var(--modal)]">
              {o.label}
            </option>
          ))}
        {[...new Set(options.map((o) => o.group).filter(Boolean))].map((g) => (
          <optgroup key={g} label={g} className="bg-[var(--modal)]">
            {options
              .filter((o) => o.group === g)
              .map((o) => (
                <option key={o.value} value={o.value} className="bg-[var(--modal)]">
                  {o.label}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
      <Chevron />
    </div>
  );
}
