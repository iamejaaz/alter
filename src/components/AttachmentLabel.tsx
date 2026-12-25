import { IconComment, IconPaperclip } from "./Icons";
import { baseName } from "../lib/fileRef";
import type { Attachment } from "../lib/store";

export default function AttachmentLabel({ a, live }: { a: Attachment; live?: boolean }) {
  const comment = a.comment !== undefined;
  return <>
    <span aria-hidden="true" className="shrink-0 text-[var(--txt-dim)]">{comment ? <IconComment /> : <IconPaperclip />}</span>
    <span className="min-w-0" title={comment ? [a.name, a.comment].filter(Boolean).join("\n") : a.name}>
      <span className={`block font-mono truncate ${comment ? "max-w-[220px] text-xs" : "max-w-[140px]"}`}>{comment ? baseName(a.name) : a.name}</span>
      {a.comment && <span className="block max-w-[220px] truncate text-[var(--txt-dim)]">{a.comment}</span>}
      {a.excerpt && <span role={live ? "status" : undefined} className="block text-xs text-[var(--txt-dim)]">{a.excerpt}</span>}
    </span>
  </>;
}
