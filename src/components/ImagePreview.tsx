import { useEffect, useRef } from "react";
import { IconClose } from "./Icons";

export default function ImagePreview({ src, onClose }: { src: string; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => before?.focus?.({ preventScroll: true });
  }, []);
  const drawing = src.startsWith("data:image/svg+xml");
  return (
    <div role="dialog" aria-modal="true" aria-label="Image preview"
      className="fixed inset-0 z-30 flex items-center justify-center bg-black/85 p-10 animate-fade-up"
      onClick={onClose}
      onKeyDown={(e) => { if (e.key === "Tab") e.preventDefault(); }}>
      <img src={src} alt="Preview" className={`max-h-full max-w-full rounded-lg object-contain shadow-2xl ${drawing ? "bg-white p-4" : ""}`}
        onLoad={drawing ? e => { const img = e.currentTarget; img.style.width = `calc((100vh - 5rem) * ${img.naturalWidth / img.naturalHeight})`; } : undefined} onClick={(e) => e.stopPropagation()} />
      <button ref={close} onClick={onClose} aria-label="Close preview" title="Close"
        className="absolute top-5 right-5 flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20">
        <IconClose />
      </button>
    </div>
  );
}
