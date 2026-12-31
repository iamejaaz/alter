import type { Message } from "./store";

export interface Step {
  text: string;
  output?: string;
  thought?: boolean;
}

export const lostResult = "No result was saved because the app closed. This may have run fully or partly. Check before running it again.";

const notRun = /^(?:(?:The user|User) denied (?:this|the) |The user (?:stopped|interrupted) the turn|No one is (?:here|available) to approve this|This was denied, so it did not run|user rejected MCP tool call|Alter is in Chat only mode, so this is switched off|A side question can only read|A panel chat can(?:not get more rights| read only)|This place is private, a panel chat cannot)/;

const outputKept = 120_000;

function dropOldest(messages: Message[]) {
  let room = outputKept;
  for (let i = messages.length - 1; i >= 0; i--) {
    const size = messages[i].output?.length;
    if (!size) continue;
    room -= size;
    if (room < 0) messages[i] = { ...messages[i], output: undefined };
  }
  return messages;
}

export function withOutput(messages: Message[], id: string, output: string): Message[] {
  let at = messages.length - 1;
  while (at >= 0 && messages[at].localStepId !== id) at--;
  if (at < 0 || !output) return messages;
  const next = messages.slice();
  next[at] = { ...next[at], output };
  return dropOldest(next);
}

export function withThought(messages: Message[], id: string, text: string): Message[] {
  if (!text || messages.some(m => m.localStepId === id)) return messages;
  const next = messages.slice();
  next.splice(next.length - (next[next.length - 1]?.role === "assistant" ? 1 : 0), 0, { role: "tool", content: "▸ Thought", localStepId: id, output: text, thought: true });
  return dropOldest(next);
}

export function stepsOf(m: Message, live: boolean): Step[] {
  if (m.thought) return m.output ? [{ text: "Thought", output: m.output, thought: true }] : [];
  return m.content.split(/\n(?=▸ )/).filter(Boolean).map((line, i) => {
    const result = m.toolResults?.[i]?.output;
    const output = m.output ?? (live && result === lostResult ? undefined : result);
    return { text: notRun.test(output ?? "") ? line.replace(/^▸\s*(?:Failed · )?/, "Denied · ") : line.replace(/^▸\s*/, ""), output };
  }).filter(step => !/^(?:(?:Failed|Denied) · )?(?:Agent|Task)(?:[: ]|$)/.test(step.text));
}
