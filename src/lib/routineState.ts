import type { Settings, Routine } from "./store";

export function routineState(settings: Settings, routines: Routine[]) {
  return {
    ...(settings.backgroundRoutines === true ? { backgroundRoutines: true } : {}),
    routines: routines.filter((r) => r.enabled).map(({ id, schedule, everyMinutes, since }) => ({ id, enabled: true, schedule, everyMinutes, since })),
  };
}
