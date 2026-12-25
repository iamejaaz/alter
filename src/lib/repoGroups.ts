export interface RepoGroup {
  name: string;
  count: number;
  base?: string | null;
  error?: string | null;
}

export const repoOf = (file: string, names: string[]) =>
  names.filter(name => name && file.startsWith(name + "/")).sort((a, b) => b.length - a.length)[0] ?? "";

export function groupByRepo<T>(items: T[], path: (item: T) => string, names: string[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = repoOf(path(item), names);
    groups.set(name, [...(groups.get(name) ?? []), item]);
  }
  return [...groups].map(([name, items]) => ({ name, items }));
}
