import { memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { setupCopyIcon } from "./CopyButton";
import { githubTarget } from "./LinkPreview";
import { lexBlocks, type Lexed } from "../lib/markdownBlocks";
import { fileLink, linkedFile, namedFile, refLabel } from "../lib/fileRef";
import { showDrawing } from "../lib/drawing";
import { mathAsSource } from "../lib/passage";
import { marked } from "marked";
import DOMPurify from "dompurify";

const DRAWN_TAGS = new Set("a abbr b bdi bdo big blockquote br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure font h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p picture pre q rp rt ruby s samp small source span strike strong sub summary sup table tbody td tfoot th thead tr tt u ul var wbr".split(" "));
const PAIRED_TAGS = new Set("address article aside footer header label main meter nav progress section".split(" "));
const inPair = (name: string, block: string) => (DRAWN_TAGS.has(name) || PAIRED_TAGS.has(name))
  && (/^(?:br|hr|img)$/.test(name) || new RegExp(`</${name}\\s*>|^\\s*<${name}(?:\\s[^>]*)?>\\s*$`, "im").test(block));
const showOtherTags = (html: string, block: string) => html.replace(/<(?!!--)(?=[/?!a-z])(?:\/?([a-z][^\s/>]*))?/gi, (tag, name = "") =>
  DRAWN_TAGS.has(name) || inPair(name.toLowerCase(), block) ? tag : "&lt;" + tag.slice(1));

marked.use({
  breaks: true,
  gfm: true,
  renderer: {
    checkbox: ({ checked }) => `<span role="img" aria-label="${checked ? "Done" : "Open"}">${checked ? "☑" : "☐"}\uFE0E</span> `,
  },
});

function cellText(cell: HTMLTableCellElement) {
  if (!cell.querySelector(".katex")) return cell.innerText;
  const copy = cell.cloneNode(true) as HTMLElement;
  mathAsSource(copy);
  copy.querySelectorAll("br").forEach(br => br.replaceWith(" "));
  return copy.textContent ?? "";
}

function tableText(table: HTMLTableElement) {
  return Array.from(table.rows, row =>
    Array.from(row.cells, cell => cellText(cell).replace(/[\t\r\n]+/g, " ").trim()).join("\t")
  ).join("\n");
}

function linkImage(img: HTMLImageElement) {
  const src = (img.getAttribute("src") ?? "").trim().replace(/^\/\//, "https://");
  if (/^data:image\//i.test(src)) return;
  const file = linkedFile(src);
  const href = /^https?:\/\//i.test(src) ? src : file && fileLink(src);
  const text = img.alt.trim() || (file ? refLabel(file) : href || "");
  if (!href || img.closest("a")) return img.replaceWith(text);
  const link = img.ownerDocument.createElement("a");
  link.href = href;
  link.textContent = text;
  img.replaceWith(link);
}

function nameLink(link: HTMLAnchorElement) {
  const href = link.getAttribute("href") ?? "";
  const file = linkedFile(href);
  if (file) return void (link.title = `Open ${refLabel(file)}`);
  if (!/^(?:https?:\/\/|mailto:)/i.test(href)) return link.replaceWith(...link.childNodes);
  const url = /^https?:/i.test(href) ? link.href : href;
  if (githubTarget(url)) link.removeAttribute("title");
  else link.title = link.title ? `${link.title}\n${url}` : url;
}

const languageOf = (code: Element) => code.className.match(/language-(\S+)/)?.[1] ?? "";
const languageLabel = (language: string) => language.replace(/^plaintext$/, "");
const hasMath = /\$|\\[([]/;
let drawMath: typeof import("../lib/math").drawMath | undefined;
let hljs: typeof import("highlight.js/lib/common").default | undefined;
export const loadColours = async () => { hljs = (await import("highlight.js/lib/common")).default; };
const loadMath = async () => { ({ drawMath } = await import("../lib/math")); };

function colour(code: HTMLElement, whole: boolean) {
  if (!hljs) return;
  const text = code.textContent ?? "";
  const head = whole ? text : text.slice(0, 5000).split("\n", 16).join("\n");
  const rest = text.slice(head.length);
  delete code.dataset.highlighted;
  code.textContent = head;
  hljs.highlightElement(code);
  code.toggleAttribute("data-rest", !!rest);
  if (rest) code.append(rest);
}

const parsed = new Map<string, string>();
const measures: (() => () => void)[] = [];

function measureLater(read: () => () => void) {
  if (measures.push(read) > 1) return;
  requestAnimationFrame(() => measures.splice(0).map(run => run()).forEach(write => write()));
}

const undrawn = new Map<Element, () => void>();
const watchers = new WeakMap<Element, IntersectionObserver>();
const reach = 1500;
let looking = false;

export function drawNear(roots: Iterable<Element>) {
  for (const root of roots) {
    const draw = undrawn.get(root);
    undrawn.delete(root);
    root.removeAttribute("data-undrawn");
    draw?.();
  }
}

function scrollerOf(root: Element) {
  let box = root.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  return box;
}

function watch(root: Element) {
  const box = scrollerOf(root);
  if (!box) return drawNear([root]);
  let watcher = watchers.get(box);
  if (!watcher) watchers.set(box, watcher = new IntersectionObserver(seen => {
    const near = seen.filter(entry => entry.isIntersecting).map(entry => entry.target);
    near.forEach(root => watcher!.unobserve(root));
    const above = CSS.supports("overflow-anchor", "auto") ? [] : near.filter(root => root.getBoundingClientRect().top < box.getBoundingClientRect().top);
    const height = () => above.reduce((sum, root) => sum + root.getBoundingClientRect().height, 0);
    const before = height();
    drawNear(near);
    const grown = height() - before;
    if (grown) box.scrollTop += grown;
  }, { root: box, rootMargin: `${reach}px 0px` }));
  watcher.observe(root);
}

function drawLater(root: HTMLElement, draw: () => void) {
  undrawn.set(root, draw);
  root.setAttribute("data-undrawn", "");
  if (looking) return;
  looking = true;
  requestAnimationFrame(() => {
    looking = false;
    const [near, far]: Element[][] = [[], []];
    for (const root of undrawn.keys()) {
      const { top, bottom } = root.getBoundingClientRect();
      (bottom > -reach && top < innerHeight + reach ? near : far).push(root);
    }
    drawNear(near);
    far.forEach(watch);
  });
}

function blockHtml(raw: string, links: string, tail: boolean) {
  const key = links + raw;
  const cached = parsed.get(key);
  if (cached !== undefined) return cached;
  const lexer = new marked.Lexer();
  Object.assign(lexer.tokens.links, JSON.parse(links));
  const tokens = lexer.lex(raw);
  marked.walkTokens(tokens, token => {
    if (token.type === "html") token.text = showOtherTags(token.text, raw);
    if (token.type === "link") token.href = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}):\d/i.test(token.href) ? `http://${token.href}` : fileLink(token.href) ?? token.href;
  });
  const body = DOMPurify.sanitize(marked.parser(tokens), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "button", "input", "select", "textarea", "dialog", "base", "link", "meta", "map", "area", "video", "audio"],
    FORBID_ATTR: ["style", "autofocus", "contenteditable", "popover", "tabindex", "usemap", "srcset", "background"],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM: true,
  }) as HTMLElement;
  for (const block of body.children) if (block instanceof HTMLElement) block.dir = "auto";
  body.querySelectorAll<HTMLElement>("pre, code").forEach(code => { code.dir = "ltr"; });
  body.querySelectorAll("img").forEach(linkImage);
  body.querySelectorAll<HTMLAnchorElement>("a").forEach(nameLink);
  body.querySelectorAll<HTMLElement>("code").forEach(code => {
    const file = !code.closest("pre, a") && namedFile(code.textContent ?? "");
    if (!file) return;
    code.classList.add("file-ref");
    code.setAttribute("role", "link");
    code.tabIndex = 0;
    code.title = `Open ${refLabel(file)}`;
  });
  const clean = body.innerHTML;
  if (tail) return clean;
  if (parsed.size >= 4000) parsed.delete(parsed.keys().next().value!);
  parsed.set(key, clean);
  return clean;
}

function Block({ raw, links, heading, tail, onGrow }: { raw: string; links: string; heading: boolean; tail: boolean; onGrow?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const expanded = useRef<Set<number>>(new Set());
  const long = useRef<Set<number>>(new Set());
  const tableOffsets = useRef<number[]>([]);
  const folds = useRef<Map<number, boolean>>(new Map());

  const html = useMemo(() => blockHtml(raw, links, tail), [raw, links, tail]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    for (const cell of root.querySelectorAll("td")) {
      const text = cell.textContent?.trim() ?? "";
      cell.classList.toggle("description-cell", text.length > 24);
      cell.classList.toggle("measurement", text.length <= 32 && /^[+−-]?[$€£₹]?[\d.,]+(?:\s?[a-zA-Z%µ]+)?$/.test(text));
    }
    root.querySelectorAll("details").forEach((details, index) => {
      details.open = folds.current.get(index) ?? details.open;
      details.ontoggle = () => { folds.current.set(index, details.open); };
    });
    const tables = root.querySelectorAll("table");
    tableOffsets.current.length = tables.length;
    tables.forEach((table, index) => {
      if (table.parentElement?.classList.contains("table-box")) return;
      const box = document.createElement("div");
      box.className = "table-box w-fit max-w-full";
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "mb-1 ml-auto flex h-6 w-6 items-center justify-center rounded-md text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]";
      setupCopyIcon(copy, "Copy table", () => tableText(table));
      table.replaceWith(box);
      box.append(copy, table);
      table.tabIndex = 0;
      table.onkeydown = event => {
        if (event.target !== table || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        table.scrollLeft += event.key === "ArrowLeft" ? -64 : 64;
      };
      table.onscroll = () => { tableOffsets.current[index] = table.scrollLeft; };
      if (tableOffsets.current[index]) table.scrollLeft = tableOffsets.current[index];
    });
  }, [html]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    if (!hasMath.test(raw)) return;
    if (tail && drawMath) return drawMath(root);
    let current = true;
    const later = (grown?: () => void) => drawLater(root, () => {
      drawMath?.(root);
      grown?.();
    });
    if (drawMath) later();
    else void loadMath().then(() => { if (current) later(onGrow); }, () => {});
    return () => {
      current = false;
      undrawn.delete(root);
    };
  }, [html]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const paint = () => root.querySelectorAll<HTMLElement>("pre code").forEach((code, idx) => {
      if (languageOf(code) && !code.dataset.highlighted) colour(code, expanded.current.has(idx));
    });
    if (hljs) paint();
    else if (root.querySelector('pre code[class*="language-"]')) void loadColours().then(paint, () => {});
    root.querySelectorAll("pre code").forEach((block, idx) => {
      const el = block as HTMLElement;
      const given = languageOf(el);
      el.classList.add("hljs");
      const pre = el.parentElement;
      if (!pre || pre.parentElement?.classList.contains("code-box")) return;
      const box = document.createElement("div");
      box.className = "code-box overflow-hidden rounded-lg bg-[var(--code-bg)]";
      const head = document.createElement("div");
      head.className = "flex select-none items-center justify-between px-3 pt-1.5 text-xs text-[var(--txt-faint)]";
      const lang = document.createElement("span");
      lang.textContent = languageLabel(given);
      const btn = document.createElement("button");
      btn.className = "copy-code flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--panel-2)] hover:text-[var(--txt)]";
      setupCopyIcon(btn, "Copy code", () => el.innerText);
      head.append(lang, btn);
      pre.replaceWith(box);
      box.append(head, pre);
      const isOpen = expanded.current.has(idx);
      pre.className = "!my-0 !rounded-none !bg-transparent !pt-1 whitespace-pre-wrap [overflow-wrap:anywhere] !overflow-hidden";
      el.classList.add("block", "overflow-hidden");
      const limit = "max-h-[15lh]";
      if (!isOpen) el.classList.add(limit);
      const more = document.createElement("button");
      more.className = "w-full select-none border-t border-[var(--bd)] py-1 text-xs text-[var(--txt-dim)] hover:text-[var(--txt)]";
      more.setAttribute("aria-expanded", String(isOpen));
      more.textContent = isOpen ? "Show less" : "Show more";
      more.onclick = () => {
        const collapsed = el.classList.toggle(limit);
        if (collapsed) expanded.current.delete(idx);
        else expanded.current.add(idx);
        if (!collapsed && el.hasAttribute("data-rest")) setTimeout(() => colour(el, true));
        more.setAttribute("aria-expanded", String(!collapsed));
        more.textContent = collapsed ? "Show more" : "Show less";
      };
      if (isOpen || long.current.has(idx)) box.append(more);
      else measureLater(() => {
        if (!el.isConnected || el.scrollHeight <= el.clientHeight + 4) return () => el.classList.remove(limit);
        long.current.add(idx);
        return () => box.append(more);
      });
    });
  }, [html]);

  useLayoutEffect(() => {
    if (!tail) ref.current?.querySelectorAll<HTMLElement>("code.language-svg").forEach(showDrawing);
  }, [html, tail]);

  return <div ref={ref} className="md-block" data-heading={heading || undefined} dangerouslySetInnerHTML={{ __html: html }} />;
}

const MemoBlock = memo(Block);
const opening = /<details[\s>]/gi;
const closing = /<\/details\s*>/gi;
const detailsCount = (raw: string, tag: RegExp) => raw.replace(/<!--[\s\S]*?-->/g, "").match(tag)?.length ?? 0;

function joinBlocks({ tokens, links }: Lexed) {
  const blocks: { raw: string; heading: boolean }[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (depth) blocks[blocks.length - 1].raw += token.raw;
    else if (token.type !== "space" && token.type !== "def") blocks.push({ raw: token.raw, heading: token.type === "heading" });
    else continue;
    if (token.type === "html" || (depth && token.type !== "code")) depth = Math.max(0, depth + detailsCount(token.raw, opening) - detailsCount(token.raw, closing));
  }
  return { blocks, links: JSON.stringify(links) };
}

export function markdownBody(text: string): HTMLElement | Promise<HTMLElement> {
  const { blocks, links } = joinBlocks(lexBlocks(text));
  const quiet = document.implementation.createHTMLDocument("");
  const body = quiet.createElement("div");
  const math: HTMLElement[] = [];
  for (const { raw } of blocks) {
    const block = quiet.createElement("div");
    block.innerHTML = blockHtml(raw, links, true);
    if (hasMath.test(raw)) math.push(block);
    body.append(block);
  }
  const labelled = new Set<HTMLElement>();
  for (const code of body.querySelectorAll("pre code")) {
    const pre = code.parentElement!;
    if (!labelled.has(pre)) pre.before(languageLabel(languageOf(code)));
    labelled.add(pre);
  }
  const draw = () => {
    math.forEach(block => drawMath?.(block));
    return body;
  };
  return math.length && !drawMath ? loadMath().then(draw, draw) : draw();
}

function Markdown({ text: latest, live, onGrow }: { text: string; live?: boolean; onGrow?: () => void }) {
  const drawn = useRef(latest);
  const due = useRef(0);
  const [tick, redraw] = useReducer((count: number) => count + 1, 0);
  if (!live || performance.now() >= due.current || !latest.startsWith(drawn.current)) drawn.current = latest;
  const text = drawn.current;
  const lexed = useRef<Lexed>();
  const { blocks, links } = useMemo(() => {
    const next = lexBlocks(text, lexed.current);
    lexed.current = live ? next : undefined;
    return joinBlocks(next);
  }, [text]);
  useLayoutEffect(() => {
    if (!live) return;
    due.current = performance.now() + Math.min(1000, (blocks[blocks.length - 1]?.raw.length ?? 0) / 50);
    onGrow?.();
  }, [blocks]);
  useEffect(() => {
    if (text === latest) return;
    const timer = setTimeout(redraw, due.current - performance.now());
    return () => clearTimeout(timer);
  }, [text, latest, tick]);
  return (
    <div className="prose-alter [&_pre]:text-[length:var(--type-meta)] [&_pre]:leading-[1.55] break-words [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-[var(--code-bg)] [&_pre]:p-3 [&_code]:font-mono [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-[var(--input)] [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-px [&_:not(pre)>code]:text-[0.86em] [&_a]:text-[var(--link)] [&_a]:underline [&_ul]:list-disc [&_ul]:ps-6 [&_ol]:list-decimal [&_ol]:ps-6 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-[1.0625rem] [&_h2]:font-semibold [&_h3]:text-[1rem] [&_h3]:font-semibold [&_table]:block [&_table]:overflow-x-auto [&_th]:border [&_th]:border-[var(--bd)] [&_th]:px-2 [&_th]:py-1 [&_td]:border [&_td]:border-[var(--bd)] [&_td]:px-2 [&_td]:py-1 [&_blockquote]:border-s-2 [&_blockquote]:border-[var(--bd)] [&_blockquote]:ps-3 [&_blockquote]:text-[var(--txt-dim)] [&_details]:my-2 [&_details]:rounded-lg [&_details]:border [&_details]:border-[var(--bd)] [&_details]:bg-[var(--panel)] [&_summary]:cursor-pointer [&_summary]:select-none [&_summary]:px-3 [&_summary]:py-1.5 [&_summary]:text-[0.8125rem] [&_summary]:text-[var(--txt-dim)] [&_summary]:marker:text-[var(--txt-faint)] [&_details[open]>summary]:border-b [&_details[open]>summary]:border-[var(--bd)] [&_details[open]>summary]:text-[var(--txt)] [&_details>*:not(summary)]:px-3 [&_details>*:not(summary)]:py-1">
      {blocks.map((block, index) => <MemoBlock key={index} raw={block.raw} links={links} heading={block.heading} tail={!!live && index === blocks.length - 1} onGrow={onGrow} />)}
    </div>
  );
}

export default memo(Markdown);
