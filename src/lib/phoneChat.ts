import type { ToolAsk } from "./api";
import { askTitle, plainText, str } from "./askText";
import { FOLDER_GONE, FOLDER_GONE_PHONE, FOLDER_LOCKED, FOLDER_LOCKED_PHONE } from "./folderGone";
import { cardOf, detailOf, MAX_DETAIL, notRead, readLater, spoken, stepWords, withoutNotes, type PanelCard } from "./panelChat";
import type { Attachment, Conversation, Message, Mode } from "./store";

export interface PhoneCard extends Omit<PanelCard, "always"> { note: string; raw: string }
export interface PhoneMessage { i: number; role: "user" | "assistant"; text: string; at: number; req?: string; files?: string }

const PAGE = 20;
const OTHER_LETTERS = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}]/u;
const code = (letter: string) => `\\u{${letter.codePointAt(0)!.toString(16)}}`;
const showOthers = (text: string) => text.replace(new RegExp(OTHER_LETTERS, "gu"), code);
const showForeign = (text: string) => text.replace(/[^\0-\x7f]/gu, code);

const ODD = /[\u0251\u0261\u0262\u026A\u0274\u0280\u028F\u0299\u029C\u029F\u1D00-\u1D2B\u2044\u2215\u29F8\uA4D0-\uA4FF\uA730\uA731\uFF0E\uFF0F]/;
const ALIKE = /[\u0250-\u{10FFFF}]/gu;
const showAlike = (text: string) => text.replace(ALIKE, letter => ODD.test(letter) || /^[\p{L}\p{Nd}\p{Nl}]$/u.test(letter) && /^[a-z0-9]+$/i.test(letter.normalize("NFKC")) ? code(letter) : letter);

const SCHEME_HOST = /((?::\/\/|:\\\\|\b(?:https?|wss?|ftp|git|ssh):[/\\])[/\\]*)([^\s/\\?#]+)/gi;
const HOSTLIKE = /[\p{L}\p{M}\p{N}_.@:-]+/gu;

export const withoutLookalikes = (text: string, joined = HOSTLIKE) => showAlike(text)
  .replace(SCHEME_HOST, (_, start, host) => start + showForeign(host))
  .replace(joined, part => /[.@:]/.test(part) && /[a-z]/i.test(part) ? showOthers(part).replace(/\u0131/g, code) : part)
  .replace(/[\p{L}\p{M}\p{N}_]+/gu, word => /\p{Script=Latin}/u.test(word) ? showOthers(word) : word);

export const rawOf = (ask: ToolAsk, folder?: string | null) => JSON.stringify([ask.tool, ask.input, ask.folder ?? folder ?? null]);

const shownText = (text = "") => withoutLookalikes(plainText(text.replace(/(\p{Extended_Pictographic})[\uFE0F\u200D]+/gu, "$1")));

export const givenAnswers = (ask: ToolAsk, answers: Record<string, unknown> = {}) => Object.fromEntries((ask.questions ?? []).map(q => {
  const said = (q.options ?? []).reduce((text, { label }) => shownText(label) === label ? text : text.split(shownText(label)).join(label), String(answers[shownText(q.question)] ?? ""));
  return [q.question, said.trim()];
}));

export function phoneCardOf(ask: ToolAsk, id: string, folder?: string | null): PhoneCard {
  const { always: _, ...card } = cardOf(ask, id, folder);
  const raw = rawOf(ask, folder);
  if (card.kind === "question") {
    const questions = card.questions.map(q => ({
      ...q, question: shownText(q.question), header: shownText(q.header), options: q.options.map(o => ({ label: shownText(o.label), description: shownText(o.description) })),
    }));
    const here = card.here && JSON.stringify(questions).length <= MAX_DETAIL;
    return { ...card, title: shownText(card.title).slice(0, 300), questions: here ? questions : [], here, note: "", raw };
  }
  const safe = (text: string) => withoutLookalikes(plainText(text), card.kind === "command" ? /\S+/g : undefined);
  const detail = safe(detailOf(ask, card.kind, folder, true));
  const note = safe((card.kind === "command" && str(ask.input.description)) || (ask.engine === "codex" && ask.description) || "");
  const here = !!detail.trim() && !ask.grantRoot && !ask.moreRights && !ask.incomplete && detail.length + note.length <= MAX_DETAIL;
  return { ...card, title: safe(askTitle(ask)).slice(0, 300), detail: here ? detail : "", note: here ? note : "", here, raw };
}

const some = (n: number, one: string, many: string) => n === 1 ? one : n ? `${n} ${many}` : "";
const filesOf = (files: Attachment[] = [], pictures = 0) => {
  const others = files.filter(f => f.kind !== "image");
  return [some(files.length - others.length + pictures, "Picture", "pictures"), some(others.length, `${others[0]?.folder ? "Folder" : "File"}: ${others[0]?.name.slice(0, 60)}`, "files")].filter(Boolean).join(", ");
};
const filesIn = (m: Message) => filesOf(m.attachments, m.pictures?.length);

const saidIn = (chat: Conversation, live?: string) => {
  const last = chat.messages.length - 1;
  return chat.messages.map((m, at) => live !== undefined && at === last && m.role === "assistant" ? { ...m, content: live } : m).filter(m => spoken(m.content ? m : { ...m, content: filesIn(m) }));
};
const messageOf = (m: Message, i: number): PhoneMessage => ({
  i, role: m.role as "user" | "assistant", text: m.role === "user" ? m.content : withoutNotes(m.content), at: m.createdAt ?? 0, ...(m.req && { req: m.req }), ...(filesIn(m) && { files: filesIn(m) }),
});
const pageOf = (said: Message[], end: number) => said.slice(Math.max(0, end - PAGE), end).map((m, k) => messageOf(m, Math.max(0, end - PAGE) + k));

export const olderOf = (chat: Conversation, before: number, live?: string) => {
  const said = saidIn(chat, live);
  return pageOf(said, Math.min(before, said.length));
};

export function phoneViewOf({ chat, cards, running, step = "", error = "", notice = "", live, connected, mode, forced = false }: {
  chat: Conversation; cards: PhoneCard[]; running: boolean; step?: string; error?: string; notice?: string; live?: string; connected: boolean; mode: Mode; forced?: boolean;
}) {
  const said = saidIn(chat, live);
  const asked = chat.messages.filter(m => m.role === "user" && !m.hidden).pop();
  const failed = running ? "" : asked?.failed ?? "";
  const last = chat.messages.filter(m => !m.hidden).pop();
  const stopped = last?.stopped || !!last && !last.peer && !last.handoff && (last.role !== "assistant" || !last.content);
  const unsure = running ? "" : notRead(chat, "phone", said);
  const problem = error || failed;
  const queued = (chat.queue ?? []).filter(q => !q.autoFixPr);
  const sendMore = chat.queueHeld === "stopped" && chat.queue?.every(q => q.from === "phone");
  const held = !running && chat.queueHeld === "lost" && queued.length ? "Waiting messages are sent after the task continues."
    : !running && chat.queueHeld && queued.length
    ? `Waiting messages are paused. To go on, ${sendMore ? "send another message or " : ""}click Resume queue in Alter on your Mac.` : "";
  return {
    chat: chat.id, title: chat.title, mode, forced, running, run: running ? chat.activeRun?.id ?? "" : "", step: running ? stepWords(step).slice(0, 200) : "",
    notice: [notice, unsure, held].filter(Boolean).join("\n") || (!running && !error && !failed && stopped ? "Stopped." : ""), error: problem === FOLDER_GONE ? FOLDER_GONE_PHONE : FOLDER_LOCKED.test(problem) ? FOLDER_LOCKED_PHONE : problem && [problem, unsure].filter(Boolean).join(" "),
    blocked: connected ? "" : "The connection of this chat was removed. Open Alter on your Mac and choose another one.",
    queued: [
      ...readLater(chat, running).map(f => ({ text: f.text, req: f.req ?? "" })),
      ...queued.map(q => ({ text: (q.display ?? q.text) || filesOf(q.attachments), req: q.req ?? "" })),
    ],
    count: said.length, messages: pageOf(said, said.length), asks: cards,
  };
}
