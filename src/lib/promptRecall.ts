import { useRef } from "react";
import type { Message } from "./store";

const promptsIn = (messages: Message[]) => messages
  .filter(m => m.role === "user" && m.content && !m.prompt && !m.hidden && !m.woke && !m.resume && !m.peer && !m.peerPrompt)
  .map(m => m.content)
  .filter((text, i, all) => text !== all[i + 1]);

export function usePromptRecall(chatKey: string, messages: Message[]) {
  const at = useRef({ chatKey: "", back: 0, text: "" });
  const shows = (text: string) => !!text && at.current.chatKey === chatKey && at.current.text === text;
  const step = (key: string, field: HTMLTextAreaElement): string | undefined => {
    if (key !== "ArrowUp" && key !== "ArrowDown") return;
    const recalled = shows(field.value);
    if (field.value && (!recalled || field.selectionStart !== field.value.length)) return;
    const prompts = promptsIn(messages);
    const back = (recalled ? at.current.back : 0) + (key === "ArrowUp" ? 1 : -1);
    if (back < 0 || (!recalled && back === 0)) return;
    if (back > prompts.length) return field.value || undefined;
    const text = back ? prompts[prompts.length - back] : "";
    at.current = { chatKey, back, text };
    return text;
  };
  return { shows, step };
}
