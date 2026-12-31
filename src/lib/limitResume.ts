import type { UsageReading } from "./api";
import { limitResetAt, type Message, type Settings } from "./store";

const FIVE_HOURS = 301 * 60000;
const WEEK = 8 * 86400000;
const spent = (window?: { percent: number }) => !!window && window.percent >= 100;

export const weeklyNotice = (text: string) => /weekly|7.day/i.test(text);

export const LOST_WAITS = [60_000, 300_000, 900_000];

export const resumeLabel = (resume: NonNullable<Message["resume"]>) => resume.source === "manual" ? "Manual retry"
  : resume.lost ? "Continued after the connection came back" : "Automatic retry after usage reset";

export const mayResume = (setting: Settings["resumeAfterLimit"], weekly: boolean) =>
  setting === "all" || (setting !== "off" && !weekly);

export function recoveryTime(reading: UsageReading | undefined, notice: string, fallback: (text: string, now: number) => number | null, now = Date.now()) {
  const weekly = spent(reading?.weekly) || weeklyNotice(notice);
  const windows = (weekly ? [reading?.weekly, reading?.session] : [reading?.session]).filter(spent);
  const confirmed = spent(weekly ? reading?.weekly : reading?.session);
  const known = confirmed && windows.every(w => w!.resetsAt);
  const at = known ? Math.max(...windows.map(w => w!.resetsAt!)) + 5000 : weekly ? null : fallback(notice, now);
  return { weekly, confirmed, known, at: at && at > now && at - now <= (weekly ? WEEK : FIVE_HOURS) ? at : null };
}

export function offeredReset(text: string, reading: UsageReading | undefined, received?: number, now = Date.now()) {
  if (!/limit/i.test(text)) return null;
  const at = limitResetAt(text, received);
  if (at) return received && (at <= now || at - received > FIVE_HOURS) ? null : at;
  const reset = spent(reading?.weekly) && (weeklyNotice(text) || /usage limit/i.test(text)) ? reading?.weekly?.resetsAt : undefined;
  return reset && reset > now && reset - now <= WEEK ? reset + 60000 : null;
}
