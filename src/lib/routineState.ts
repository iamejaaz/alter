import type { Conversation, Settings, Routine } from "./store";

export const routineOf = (c: Conversation, routines: Routine[]) =>
  routines.find((r) => (c.routineId ? r.id === c.routineId : c.title === `⏱ ${r.name}`)) ?? null;

export function routineState(settings: Settings, routines: Routine[]) {
  return {
    ...(settings.backgroundRoutines === true ? { backgroundRoutines: true } : {}),
    routines: routines.filter((r) => r.enabled).map(({ id, schedule, everyMinutes, since }) => ({ id, enabled: true, schedule, everyMinutes, since })),
  };
}
