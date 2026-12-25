import { goalState, type Goal } from "../lib/goal";

const action = "rounded-md px-1.5 py-1 text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]";

export default function GoalSection({ goal, running, onPause, onResume, onClear }: {
  goal: Goal;
  running: boolean;
  onPause: () => void;
  onResume: () => void;
  onClear: () => void;
}) {
  return (
    <section aria-label="Goal" className="px-1.5 pb-2">
      <div className="flex min-h-11 items-center gap-1 text-[var(--txt-dim)]">
        <h3 className="min-w-0 flex-1">Goal <span className="text-[var(--txt-faint)]">· {goalState(goal, running)}</span></h3>
        {goal.status !== "met" && (running
          ? <button type="button" className={action} title="Stop the agent and keep the goal" onClick={onPause}>Pause</button>
          : <button type="button" className={action} onClick={onResume}>Resume</button>)}
        <button type="button" className={action} title={goal.status === "met" ? "Remove it from this panel" : "Stop working toward this goal"} onClick={onClear}>Clear</button>
      </div>
      <p className="line-clamp-4 text-[length:var(--type-ui)] leading-5 text-[var(--txt)] [overflow-wrap:anywhere]" title={goal.text}>{goal.text}</p>
    </section>
  );
}
