import type { Conversation } from "./store";

export interface Goal {
  text: string;
  status: "open" | "met" | "blocked" | "failed" | "ended";
  session?: string;
  codex?: boolean;
}

export type GoalCommand = { action: "show" | "pause" | "resume" | "clear" } | { action: "set"; text: string };

export const GOAL_RESUME = "Continue working toward the goal.";
export const goalPrompt = (text: string) => `Work toward this goal until it is met:\n\n${text}`;
const LONGEST = 4000;

export function parseGoal(typed: string): GoalCommand | undefined {
  const text = typed.match(/^\/goal(?:\s+([\s\S]*))?$/i)?.[1]?.trim();
  if (text === undefined && !/^\/goal\s*$/i.test(typed)) return;
  const word = text?.toLowerCase();
  if (!text) return { action: "show" };
  return word === "pause" || word === "resume" || word === "clear" ? { action: word } : { action: "set", text };
}

export function goalOf(chat: Conversation | undefined, codex: boolean) {
  const goal = chat?.goal;
  return goal && !!goal.codex === codex && (!goal.session || goal.session === (codex ? chat.codexThreadId : chat.claudeSessionId)) ? goal : undefined;
}

export const goalRunning = (chat: Conversation) => !!chat.activeRun && (!!chat.activeRun.goal || !chat.goal?.codex);

export const goalProblem = (goal: GoalCommand, mode: string | undefined, side: boolean) =>
  goal.action !== "set" && goal.action !== "resume" ? undefined
    : side ? "A side question cannot have a goal. Set it in the main chat."
    : mode === "plan" || mode === "chat" ? "A goal needs a mode that can work. Choose Auto, Accept edits or Ask first, then try again."
    : goal.action === "set" && goal.text.length > LONGEST ? `Keep the goal under ${LONGEST.toLocaleString()} characters. This one has ${goal.text.length.toLocaleString()}.`
    : undefined;

export const goalOver = (goal: Goal) => goal.status === "met" || goal.status === "failed" || goal.status === "ended";

export const goalState = (goal: Goal, running: boolean) =>
  goal.status === "met" ? "Met" : goal.status === "failed" ? "Cannot be met" : goal.status === "ended" ? "Ended" : goal.status === "blocked" ? "Blocked" : running ? "Working" : "Paused";

export const goalLine = (goal: Goal | undefined, running: boolean) =>
  goal ? `Goal, ${goalState(goal, running).toLowerCase()}: ${goal.text}` : "No goal in this chat. Type /goal and what must be true when the work is done.";
