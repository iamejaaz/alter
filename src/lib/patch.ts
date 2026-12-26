import type { CodeLine, LineRange } from "../components/CodeView";
import { codeLines } from "./codeLines";

export interface PatchLine extends CodeLine {
  text: string;
  before?: number;
  after?: number;
}

const MOST = 5000;

const note = (text: string, shown = text): PatchLine => ({ text, html: codeLines(shown, "")[0], number: "", kind: "note" });

export function patchLines(patch: string, file: string) {
  const all = patch.split("\n", MOST + 1);
  if (!all[all.length - 1]) all.pop();
  const rows: PatchLine[] = [];
  const first = all.findIndex(text => text.startsWith("@@ "));
  if (first < 0) return { rows: all.filter(text => !/^(?:diff --git|index) /.test(text)).map(text => note(text)), added: 0, removed: 0, cut: false };
  let before = 0, after = 0, added = 0, removed = 0;
  let hunk: PatchLine[] = [];
  const finish = () => {
    for (const side of ["del", "add"] as const) {
      const mine = hunk.filter(row => row.kind !== "note" && (row.kind === side || !row.kind));
      const html = codeLines(mine.map(row => row.text.slice(1)).join("\n"), file);
      mine.forEach((row, i) => { row.html = html[i]; });
    }
    rows.push(...hunk);
    hunk = [];
  };
  for (const text of all.slice(first, MOST)) {
    const start = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/);
    if (start) {
      finish();
      [before, after] = [Number(start[1]), Number(start[2])];
      rows.push(note(text, start[3].trim() || "⋯"));
    } else if (text.startsWith("+")) added++, hunk.push({ text, html: "", number: "", kind: "add", after: after++ });
    else if (text.startsWith("-")) removed++, hunk.push({ text, html: "", number: "", kind: "del", before: before++ });
    else if (text.startsWith("\\")) hunk.push(note(text, text.slice(2)));
    else hunk.push({ text, html: "", number: "", before: before++, after: after++ });
  }
  finish();
  const width = Math.max(3, String(Math.max(before, after)).length);
  const column = (n?: number) => String(n ?? "").padStart(width);
  for (const row of rows) row.number = `${column(row.before)} ${column(row.after)} ${row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}`;
  return { rows, added, removed, cut: all.length > MOST };
}

export function sideBySide(rows: PatchLine[]): PatchLine[] {
  const width = Math.max(3, ...rows.map(row => String(row.after ?? row.before ?? "").length));
  const column = (n?: number) => String(n ?? "").padStart(width);
  let top = 1, left = 1, right = 1, last: PatchLine["kind"];
  return rows.map(row => {
    const kind = row.kind === "note" && row.text.startsWith("\\") && last ? last : row.kind;
    if (kind === "del" || kind === "add") {
      if (last === "add" && kind === "del") top = left = right = Math.max(left, right);
      last = kind;
      const number = row.kind === "note" ? "" : kind === "del" ? `${column(row.before)} -` : `${column(row.after)} +`;
      return { ...row, number, place: { row: kind === "del" ? left++ : right++, side: kind === "del" ? "left" : "right" } };
    }
    last = undefined;
    top = Math.max(top, left, right);
    left = right = top + 1;
    return { ...row, number: row.kind ? "" : `${column(row.before)}  `, place: { row: top++, other: row.kind ? undefined : `${column(row.after)}  ` } };
  });
}

export function patchPlace(rows: PatchLine[], [from, to]: LineRange, file: string) {
  const chosen = rows.slice(from, to + 1).filter(row => row.kind !== "note");
  const side = chosen.some(row => row.after) ? "after" : "before";
  const numbers = chosen.map(row => row[side]).filter(n => n) as number[];
  const [start, end] = [numbers[0], numbers[numbers.length - 1]];
  return {
    place: `${file}:${start}${end > start ? `-${end}` : ""}${side === "before" ? " (removed)" : ""}`,
    code: chosen.map(row => row.text).join("\n"),
  };
}
