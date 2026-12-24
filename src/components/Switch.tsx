export default function Switch({ on, onChange, title }: { on: boolean; onChange: () => void; title?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onChange}
      title={title}
      className="grid h-7 w-[30px] shrink-0 place-items-center rounded-full"
    >
      <span className={`block h-[18px] w-[30px] rounded-full p-[2px] transition-colors ${on ? "bg-[var(--txt)]" : "bg-zinc-600 [[data-theme=light]_&]:bg-zinc-500"}`}>
        <span className={`block h-[14px] w-[14px] rounded-full transition-transform ${on ? "translate-x-[12px] bg-[var(--bg)]" : "bg-white"}`} />
      </span>
    </button>
  );
}
