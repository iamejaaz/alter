import { memo, useEffect, useMemo, useRef } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import renderMathInElement from "katex/contrib/auto-render";
import "katex/dist/katex.min.css";

marked.setOptions({ breaks: true, gfm: true });

function Markdown({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const expanded = useRef<Set<number>>(new Set());

  const html = useMemo(() => {
    const raw = marked.parse(text, { async: false }) as string;
    return DOMPurify.sanitize(raw, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["style", "form", "button", "input", "select", "textarea", "dialog", "base", "link", "meta"],
      FORBID_ATTR: ["style", "autofocus", "contenteditable", "popover", "tabindex"],
      ALLOW_DATA_ATTR: false,
    });
  }, [text]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    try {
      renderMathInElement(root, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "$", right: "$", display: false },
          { left: "\\(", right: "\\)", display: false },
          { left: "\\[", right: "\\]", display: true },
        ],
        throwOnError: false,
      });
    } catch {
      /* ignore math errors */
    }
    root.querySelectorAll("pre code").forEach((block, idx) => {
      const el = block as HTMLElement;
      if (el.dataset.highlighted) return;
      const given = el.className.match(/language-(\S+)/)?.[1] ?? "";
      hljs.highlightElement(el);
      const pre = el.parentElement;
      if (!pre || pre.parentElement?.classList.contains("code-box")) return;
      const box = document.createElement("div");
      box.className = "code-box my-2 overflow-hidden rounded-lg bg-[var(--code-bg)]";
      const head = document.createElement("div");
      head.className = "flex items-center justify-between px-3 pt-1.5 text-xs text-[var(--txt-faint)]";
      const lang = document.createElement("span");
      lang.textContent = given.replace(/^plaintext$/, "");
      const btn = document.createElement("button");
      btn.textContent = "Copy";
      btn.className = "copy-code rounded px-1.5 py-0.5 hover:bg-[var(--panel-2)] hover:text-[var(--txt)]";
      btn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(el.innerText);
          btn.textContent = "Copied";
        } catch {
          btn.textContent = "Copy failed";
        }
        setTimeout(() => (btn.textContent = "Copy"), 1200);
      };
      head.append(lang, btn);
      pre.replaceWith(box);
      box.append(head, pre);
      const isOpen = expanded.current.has(idx);
      pre.className = "!my-0 !rounded-none !bg-transparent !pt-1 whitespace-pre-wrap [overflow-wrap:anywhere] !overflow-hidden";
      el.classList.add("block", "overflow-hidden");
      const limit = "max-h-[15lh]";
      if (!isOpen) el.classList.add(limit);
      const more = document.createElement("button");
      more.className = "w-full border-t border-[var(--bd)] py-1 text-xs text-[var(--txt-dim)] hover:text-[var(--txt)]";
      more.textContent = isOpen ? "Show less" : "Show more";
      more.onclick = () => {
        const collapsed = el.classList.toggle(limit);
        if (collapsed) expanded.current.delete(idx);
        else expanded.current.add(idx);
        more.textContent = collapsed ? "Show more" : "Show less";
      };
      if (isOpen || el.scrollHeight > el.clientHeight + 4) box.append(more);
      else el.classList.remove(limit);
    });
  }, [html]);

  return (
    <div
      ref={ref}
      className="prose-alter text-sm leading-[1.55] [&_pre]:text-[0.8125rem] [&_pre]:leading-[1.55] break-words [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-[var(--code-bg)] [&_pre]:p-3 [&_code]:font-mono [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-[var(--input)] [&_:not(pre)>code]:text-[var(--txt)] [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:text-[0.9em] [&_a]:text-indigo-400 [&_a]:underline [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-[1rem] [&_h2]:font-semibold [&_h3]:font-semibold [&_p]:my-2 [&_li]:my-0.5 [&_table]:block [&_table]:overflow-x-auto [&_th]:border [&_th]:border-[var(--bd)] [&_th]:px-2 [&_th]:py-1 [&_td]:border [&_td]:border-[var(--bd)] [&_td]:px-2 [&_td]:py-1 [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--bd)] [&_blockquote]:pl-3 [&_blockquote]:text-[var(--txt-dim)] [&_details]:my-2 [&_details]:rounded-lg [&_details]:border [&_details]:border-[var(--bd)] [&_details]:bg-[var(--panel)] [&_summary]:cursor-pointer [&_summary]:select-none [&_summary]:px-3 [&_summary]:py-1.5 [&_summary]:text-[0.8125rem] [&_summary]:text-[var(--txt-dim)] [&_summary]:marker:text-[var(--txt-faint)] [&_details[open]>summary]:border-b [&_details[open]>summary]:border-[var(--bd)] [&_details[open]>summary]:text-[var(--txt)] [&_details>*:not(summary)]:px-3 [&_details>*:not(summary)]:py-1"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export default memo(Markdown);
