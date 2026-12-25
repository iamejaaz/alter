import { IconComment, IconFolder, IconPaperclip } from "./Icons";
import { baseName } from "../lib/fileRef";
import type { Attachment } from "../lib/store";

export default function AttachmentLabel({ a, live, onUnpack }: { a: Attachment; live?: boolean; onUnpack?: () => void }) {
  const comment = a.comment !== undefined;
  return <>
    <span aria-hidden="true" className="shrink-0 text-[var(--txt-dim)]">{comment ? <IconComment /> : a.folder ? <IconFolder /> : <IconPaperclip />}</span>
    <span className="min-w-0" title={comment ? [a.name, a.comment].filter(Boolean).join("\n") : a.folder ? a.path : a.name}>
      <span className={`block font-mono truncate ${comment ? "max-w-[220px] text-xs" : "max-w-[140px]"}`}>{comment ? baseName(a.name) : a.name}</span>
      {a.comment && <span className="block max-w-[220px] truncate text-[var(--txt-dim)]">{a.comment}</span>}
      {(a.excerpt || onUnpack) && <span role={live ? "status" : undefined} className="flex gap-2 text-xs text-[var(--txt-dim)]">{a.excerpt}
        {onUnpack && <button className="text-[var(--txt)] hover:underline" onClick={onUnpack}>Put in message</button>}</span>}
    </span>
  </>;
}
