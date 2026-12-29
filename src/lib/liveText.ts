import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { Conversation, Message } from "./store";

const KEEP_EVERY = 500;
interface Live { text: string; open: boolean; keep: (text: string) => void; timer?: number }

const answers = new Map<string, Live>();
const listeners = new Set<() => void>();
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function takePending(live: Live) {
  if (live.timer === undefined) return;
  window.clearTimeout(live.timer);
  live.timer = undefined;
  return live.text;
}

function keepNow(live: Live) {
  const text = takePending(live);
  if (text !== undefined) live.keep(text);
}

export function writeLive(id: string, text: string, keep: (text: string) => void) {
  const live = answers.get(id);
  if (!live?.open) {
    answers.set(id, { text, open: true, keep });
    keep(text);
    return;
  }
  if (live.text === text) return;
  live.text = text;
  live.timer ??= window.setTimeout(() => keepNow(live), KEEP_EVERY);
  listeners.forEach(listener => listener());
}

export function closeLive(id: string) {
  const live = answers.get(id);
  if (!live) return;
  live.open = false;
  return takePending(live);
}

export const liveAnswer = (id: string) => {
  const live = answers.get(id);
  return live?.open ? live.text : undefined;
};

export const forgetLive = (id: string) => { answers.delete(id); };
export function keepAllLive() {
  const open = [...answers.values()].filter(live => live.open);
  if (open.length) flushSync(() => open.forEach(live => {
    takePending(live);
    live.keep(live.text);
  }));
}

export function withAnswer(c: Conversation, text: string): Conversation {
  const last = c.messages[c.messages.length - 1];
  const answer: Message = { role: "assistant", content: text, createdAt: last?.createdAt ?? Date.now() };
  return { ...c, messages: [...c.messages.slice(0, -1), answer] };
}

const idle = () => () => {};
export function useLiveText(id: string, shown: string, saved: string, live: boolean) {
  const text = useSyncExternalStore(live ? subscribe : idle, () => live ? answers.get(id)?.text : undefined);
  return text && saved && text.startsWith(saved) && shown.endsWith(saved) ? shown.slice(0, -saved.length) + text : shown;
}
