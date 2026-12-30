import { invoke } from "@tauri-apps/api/core";
import { markdownBody } from "../components/Markdown";
import { mediaCaptions } from "../components/MediaStrip";
import { foldPlaces } from "./chatSearch";
import { baseName } from "./fileRef";
import type { Attachment, Message } from "./store";

export function textNodes(el: HTMLElement) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest("button, time[data-message-time], .katex-mathml, .sr-only") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: Text[] = [];
  let raw = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
    raw += node.nodeValue ?? "";
  }
  return { nodes, raw };
}

export interface MessageRow { m: Message; i: number; at: number; failed: boolean; live: boolean }
interface MessageText { parts: (string | Attachment)[]; low?: string }

const missing = new Map<string, boolean>();
const unread = (part: string | Attachment): part is Attachment => typeof part !== "string" && !missing.has(part.id);

const attachmentText = (a: Attachment, peer: boolean) =>
  a.kind === "image" ? a.dataUrl ? "" : a.stored ? a : "Image unavailable"
    : peer ? a.name + (a.text ?? "")
      : (a.comment !== undefined ? baseName(a.name) : a.name) + (a.comment ?? "") + (a.excerpt ?? "");
const status = (peer?: { name: string; status?: string }) => peer ? `→ ${peer.name}${peer.status ? ` · ${peer.status}` : ""}` : "";

export async function readMessage({ m, failed, live }: MessageRow, base?: string | null): Promise<MessageText> {
  if (m.role === "user") return { parts: [
    ...(m.attachments ?? []).map(a => attachmentText(a, false)),
    m.resume && (m.content || m.quote) ? m.resume.source === "automatic" ? "Automatic retry after usage reset" : "Manual retry" : "",
    m.quote ?? "", m.content, status(m.peer), failed ? `Failed · ${m.failed}` : "",
  ] };
  const body = m.content ? markdownBody(m.content) : undefined;
  return { parts: [
    ...(m.peer ? [`From ${m.peer.name}`, ...(m.attachments ?? []).map(a => attachmentText(a, true))] : []),
    ...(body ? [textNodes(body instanceof Promise ? await body : body).raw, live ? "" : await mediaCaptions(m.content, m.pictures, base), status(m.sentTo)] : []),
  ] };
}

const joined = (parts: MessageText["parts"], gone?: boolean) =>
  foldPlaces(parts.map(part => typeof part === "string" ? part : gone ?? missing.get(part.id) ? "Image unavailable" : "").join("")).low;

const timesIn = (text: string, term: string) => {
  let times = 0;
  for (let from = text.indexOf(term); from >= 0; from = text.indexOf(term, from + term.length)) times++;
  return times;
};

export function countIn(text: MessageText, term: string): number | Promise<number> {
  if (text.low === undefined) {
    const images = text.parts.filter(unread);
    if (images.length) {
      const times = timesIn(joined(text.parts, false), term);
      if (times === timesIn(joined(text.parts, true), term)) return times;
      return Promise.all(images.map(a => invoke("load_attachment", { id: a.id }).then(() => missing.set(a.id, false), () => missing.set(a.id, true))))
        .then(() => countIn(text, term));
    }
    text.low = joined(text.parts);
    text.parts = [];
  }
  return timesIn(text.low, term);
}
