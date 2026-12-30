const actions = [
  [/^(?:Bash:|Running (?!background task)|Command:)/i, "Running a command", "Ran a command", "Ran commands"],
  [/^Read(?:ing)?\s(?!the browser)/, "Reading files", "Read a file", "Read files"],
  [/^(?:Grep|Glob|Listing|Looking through|Searching (?!the web))\b/, "Searching files", "Searched files"],
  [/^(?:Edit|Editing|Write|Writing (?!response)|Delete)\b/, "Updating files", "Updated a file", "Updated files"],
  [/^(?:Search |Search(?:ing|ed) the web|Fetch )/, "Checking the web", "Checked the web"],
  [/^Browser:/, "Using the browser", "Used the browser"],
  [/^Agent:/, "Working with an agent", "Started an agent", "Started agents"],
] as const;

function action(line: string) {
  return actions.find(([pattern]) => pattern.test(line));
}

export function activityLabel(line: string) {
  const bytes = line.match(/^(\d+ KB received) · Running /);
  if (bytes) return "Running a command · " + bytes[1];
  if (/^(?:Task|Agent) (?:finished|failed|stopped):/.test(line)) return line.split(":")[0];
  return action(line)?.[1] ?? line;
}

const live = [
  [/^Bash: (.+)/, "Running "],
  [/^Read (.+)/, "Reading "],
  [/^Edit (.+)/, "Editing "],
  [/^Write (.+)/, "Writing "],
  [/^Grep (.+)/, "Searching for "],
  [/^Glob (.+)/, "Finding files "],
  [/^Fetch (.+)/, "Reading "],
  [/^Search (.+)/, "Searching the web for "],
  [/^Browser: (.+)/, "Browser: "],
] as const;

export function liveLabel(line: string, note?: string) {
  if (note?.trim()) return note.trim();
  const [, bytes, step] = line.match(/^(?:(\d+ KB received) · )?((?:Running (?!background task)|Reading |Editing |Writing |Searching |Listing |Looking through ).+)/s) ?? [];
  if (step) return bytes ? `${step} · ${bytes}` : step;
  for (const [pattern, verb] of live) {
    const found = line.match(pattern);
    if (found) return verb + found[1];
  }
  return activityLabel(line);
}

export function thinkingNow(text: string) {
  const recent = text.length > 2000 ? text.slice(-2000).replace(/^[^\n]*?(?:[.!?]\s|\n)/, "") : text;
  return recent.replace(/\*\*/g, "").match(/[^\n]{11,}?[.!?](?=\s)/g)?.pop()?.trim().slice(0, -1) ?? "";
}

export function stepSummary(lines: string[]) {
  const counts = new Map<typeof actions[number], number>();
  let other = 0;
  for (const line of lines) {
    const item = action(line);
    if (item) counts.set(item, (counts.get(item) ?? 0) + 1);
    else other++;
  }
  const labels = Array.from(counts, ([item, n]) => n > 1 && item[3] ? item[3] : item[2]);
  if (!labels.length) return lines.length === 1 ? "1 step" : lines.length + " steps";
  const extra = labels.length > 2 || other > 0;
  return labels.slice(0, 2).map((label, i) => i ? label.toLowerCase() : label).join(", ") + (extra ? " and more" : "");
}
