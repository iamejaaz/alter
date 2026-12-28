export type ConfirmOptions = { confirmLabel?: string; destructive?: boolean; keepLabel?: string };
type Opener = (message: string, opts: ConfirmOptions) => void;

let opener: Opener | null = null;
let resolver: ((v: boolean) => void) | null = null;
const waiting: (() => void)[] = [];

export function registerConfirm(fn: Opener | null) {
  opener = fn;
}

export function resolveConfirm(value: boolean) {
  const r = resolver;
  resolver = null;
  r?.(value);
  if (waiting.length) setTimeout(() => { if (!resolver) waiting.shift()?.(); });
}

export function confirmDialog(message: string, opts: ConfirmOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    if (!opener) {
      resolve(typeof window !== "undefined" ? window.confirm(message) : true);
      return;
    }
    const open = () => {
      resolver = resolve;
      opener?.(message, opts);
    };
    if (resolver || waiting.length) waiting.push(open);
    else open();
  });
}

export function stopsText(kind: "routine" | "connector", names: string[], next: "connection" | "place" | "project") {
  if (!names.length) return "";
  const one = names.length === 1;
  const quoted = names.map(name => `"${name}"`);
  const shown = quoted.length > 3 ? [...quoted.slice(0, 2), `${quoted.length - 2} more`] : quoted;
  return ` The ${kind}${one ? "" : "s"} ${[shown.slice(0, -1).join(", "), ...shown.slice(-1)].filter(Boolean).join(" and ")} will stop until you choose another ${next} for ${one ? "it" : "them"}.`;
}
