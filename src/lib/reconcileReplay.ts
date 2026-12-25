import type { Message } from "./store";

function joinSegment(saved: Message[], replay: Message[]) {
  if (!replay.length) return saved;
  if (!replay[0].content && replay[0].role === "assistant") return [...saved, ...replay];
  const limit = Math.min(saved.length, replay.length);
  for (let n = limit; n > 0; n--) {
    const from = saved.length - n;
    const same = replay.every((next, i) => {
      if (i >= n) return true;
      const prev = saved[from + i];
      if (prev.role !== next.role) return false;
      if (prev.localStepId && next.localStepId) return prev.localStepId === next.localStepId;
      if (prev.content === next.content) return true;
      if (next.role === "tool") return next.content === prev.content.replace(/^▸ /, "▸ Failed · ");
      return next.role === "assistant" && (
        (i === 0 && prev.content.endsWith(next.content)) ||
        (i === n - 1 && next.content.startsWith(prev.content))
      );
    });
    if (same) {
      const overlap = replay.slice(0, n).map((next, i) => {
        const prev = saved[from + i];
        if (prev.role === "assistant" && prev.content.endsWith(next.content)) return prev;
        if (prev.role === "tool" && prev.content.startsWith("▸ Failed · ")) return prev;
        return prev.output && !next.output ? { ...next, output: prev.output } : next;
      });
      return [...saved.slice(0, from), ...overlap, ...replay.slice(n)];
    }
  }
  return [...saved, ...replay];
}

export function reconcileReplay(saved: Message[], replay: Message[]) {
  const boundaries = new Map<string, number>();
  saved.forEach((m, i) => { if (m.followUpId) boundaries.set(m.followUpId, i); });
  const merged: Message[] = [];
  let left = 0, right = 0;
  for (const [i, m] of replay.entries()) {
    if (!m.followUpId) continue;
    const at = boundaries.get(m.followUpId) ?? saved.length;
    if (at < left) continue;
    merged.push(...joinSegment(saved.slice(left, at), replay.slice(right, i)), m);
    left = Math.min(at + 1, saved.length);
    right = i + 1;
  }
  return [...merged, ...joinSegment(saved.slice(left), replay.slice(right))];
}
