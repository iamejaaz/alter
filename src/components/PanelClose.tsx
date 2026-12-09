import { IconClose } from "./Icons";

export default function PanelClose({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <button
      type="button"
      onClick={onClose}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--txt-dim)] transition-colors hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
      title="Close"
      aria-label={label}
    >
      <IconClose />
    </button>
  );
}
