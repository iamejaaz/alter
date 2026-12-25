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
