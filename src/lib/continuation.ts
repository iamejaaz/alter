export function continuation(content: string, finish: string | undefined, tools: boolean, open: boolean) {
  const text = content.trim();
  if (finish && !["length", "stop", "tool_calls"].includes(finish)) return;
  if (finish === "length" && text) return "length";
  if (!text) return "empty";
  if (!tools || text.includes("[needs-claude-code]")) return;
  const tail = text.slice(-600);
  if (/\?(?:[\s*_`"’”)]|$)|\b(blocked|cannot proceed|can't proceed|unable to proceed|need (?:you|your|approval|permission)|waiting for (?:you|approval|permission)|please (?:choose|confirm|provide|approve|sign in)|let me know|if you (?:want|prefer|approve)|once you)\b/i.test(tail)) return;
  const commitment = /(?:^|[.!:\n]\s*)\s*(?:next[, ]+|now[, ]+)?(?:let me|i['’]ll|i will|i['’]m (?:going to|currently))\s+(?:now |also |first )?(?:check|test|run|inspect|read|review|verify|fix|implement|update|continue|look|investigate|start|try|apply|build|work|examine|trace|debug|compare|finish|push|wait|monitor|proceed)\b(?:[^.!?\n]|\.(?=\S)){0,250}[.:…]*$/i;
  if (commitment.test(tail)) return "progress";
  if (open && !/\b(?:all (?:done|steps (?:are )?complete)|task (?:is )?complete|finished the task|nothing (?:else )?remains)\b/i.test(tail)) return "plan";
}
