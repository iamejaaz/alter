import type { ToolAsk } from "./api";
import { deletesFiles, forcePushes } from "./tools";

export const str = (v: unknown) => (typeof v === "string" ? v : "");
export const fileChanges = (ask: ToolAsk) => (Array.isArray(ask.input.changes) ? ask.input.changes as { path: string; kind: string; diff: string; to?: string }[] : []);

const hostOf = (site?: string | null) => site?.replace(/^https?:\/\//, "");

const NO_SITE = "Alter could not check which site this is for.";

const STEPS: Record<string, [on: string, alone: string]> = {
  click: ["click on", "click in"],
  type: ["type on", "type in"],
  press_key: ["press keys on", "press keys in"],
  drag: ["drag on", "drag in"],
  set_value: ["fill in a field on", "fill in a field in"],
  resize: ["change the page size on", "change the page size in"],
};

export const stepSite = (ask: ToolAsk) => (/^mcp__tabs__(?:navigate|tab_open)$/.test(ask.tool) ? ask.target : ask.site) || "";

export function stepTitle(ask: ToolAsk): string {
  const tool = ask.tool.replace("mcp__tabs__", "");
  const host = hostOf(stepSite(ask));
  const end = (on: string, alone: string) => `Let Alter ${host ? `${on} ${host}` : `${alone} your browser`}?`;
  if (tool === "batch") {
    const count = Array.isArray(ask.input.actions) ? ask.input.actions.length : 0;
    const steps = `do ${count} ${count === 1 ? "step" : "steps"}`;
    return end(`${steps} on`, `${steps} in`);
  }
  if (tool === "tab_open") return end("open", "open a page in");
  if (tool === "navigate") {
    const way = str(ask.input.url).trim().toLowerCase();
    if (host || !["back", "forward", "reload"].includes(way)) return end("go to", "go to another page in");
    const move = way === "reload" ? "reload a page" : `go ${way}`;
    const from = hostOf(ask.site);
    return `Let Alter ${move} ${from ? `on ${from}` : "in your browser"}?`;
  }
  return end(...STEPS[tool] ?? [`use ${tool.replace(/_/g, " ")} on`, `use ${tool.replace(/_/g, " ")} in`]);
}

const HIDDEN = /(?![\n\t ])[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const codeOf = (c: string) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`;
export const plainText = (text: string) => text.replace(/\r\n/g, "\n").replace(HIDDEN, codeOf);

const EMOJI = /(?!\p{C})\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?/u.source;
const VIRAMA = /[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D\u0DCA]/.source;
const JOINED = [`${EMOJI}(?:\\u200D${EMOJI})*`, "[0-9#*]\\uFE0F\\u20E3", `${VIRAMA}[\\u200C\\u200D](?=\\p{L})`, "(?!\\p{C})\\p{Script=Arabic}\\u200C(?=\\p{Script=Arabic})"].join("|");
const JOINED_OR_HIDDEN = new RegExp(`(${JOINED})|${HIDDEN.source}`, "gu");
export const cardText = (text: string, prose = false) =>
  text.replace(/\r\n/g, "\n").replace(JOINED_OR_HIDDEN, (c, joined) => joined || (prose && /[\u00A0\u202F\u3000]/.test(c)) ? c : codeOf(c));

export const placeNote = ({ places }: ToolAsk, path: string, shown: string) =>
  places?.[path] && `${path === shown ? "This path" : path} is a link. The change goes to ${places[path]}`;

type Fields = Record<string, unknown>;
const onlyHas = (value: unknown, keys: string[]): value is Fields => !!value && typeof value === "object" && Object.entries(value).every(([key, v]) => v == null || keys.includes(key));
const pathsIn = (value: unknown) => value == null ? [] : Array.isArray(value) && value.every((v) => v && typeof v === "string") ? value as string[] : null;

function wantedRights({ network, more }: NonNullable<ToolAsk["rights"]>): string[] | null {
  const wants: string[] = [];
  if (network) {
    if (!onlyHas(network, ["host", "protocol"]) || !str(network.host) || !str(network.protocol)) return null;
    wants.push(`connect to ${network.host} (${network.protocol})`);
  }
  if (!more) return wants;
  if (!onlyHas(more, ["network", "fileSystem"])) return null;
  if (more.network) {
    if (!onlyHas(more.network, ["enabled"]) || more.network.enabled !== true) return null;
    wants.push("use the network");
  }
  if (more.fileSystem) {
    if (!onlyHas(more.fileSystem, ["read", "write", "entries"])) return null;
    const entries = (more.fileSystem.entries ?? []) as { access: string; path: { type: string; path: string } }[];
    if (!Array.isArray(entries) || !entries.every((e) => ["read", "write"].includes(e?.access) && e.path?.type === "path")) return null;
    const all = (old: unknown, access: string) => pathsIn([...new Set([...pathsIn(old) ?? [""], ...entries.filter((e) => e.access === access).map((e) => e.path.path)])]);
    const read = all(more.fileSystem.read, "read");
    const write = all(more.fileSystem.write, "write");
    if (!read || !write) return null;
    if (read.length) wants.push(`read ${read.join(", ")}`);
    if (write.length) wants.push(`change ${write.join(", ")}`);
  }
  return wants;
}

function rightsText(rights: NonNullable<ToolAsk["rights"]>): string {
  const wants = wantedRights(rights);
  if (wants?.length) return `Wants to ${wants.join(", and to ")}`;
  return `Asks for more rights than usual${rights.network || rights.more ? `: ${JSON.stringify(rights)}` : ""}`;
}

const withoutEnd = (path: string) => path.replace(/(.)[\\/]+$/, "$1");

export function alsoTrue(ask: ToolAsk, chatFolder?: string | null): string[] {
  const i = ask.input;
  const where = ask.folder || str(i.cwd);
  const moved = fileChanges(ask).filter((c) => c.to && c.to !== c.path);
  return [
    ask.tool === "Bash" && where && withoutEnd(where) !== withoutEnd(chatFolder ?? "") && `Runs in ${where}`,
    i.dangerouslyDisableSandbox === true && "Runs outside the sandbox",
    ask.moreRights && rightsText(ask.rights ?? {}),
    ...moved.map((c) => `${c.path} moves to ${c.to}`),
    ask.tool === "Edit" && i.replace_all === true && "Changes every place with this text",
    ask.tool === "Write" && i.content === "" && "The file will be empty",
    ask.tool === "NotebookEdit" && i.edit_mode === "delete" && "Deletes the cell",
  ].filter((line): line is string => !!line);
}

export function describe(ask: ToolAsk): { title: string; detail: string; mono: boolean; caption?: string } {
  const i = ask.input;
  switch (ask.tool) {
    case "Bash":
      return { title: "Run this command?", detail: str(i.command), mono: true };
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit": {
      const changes = fileChanges(ask);
      if (changes.length > 1) {
        const count = (kind: string) => changes.filter((c) => c.kind === kind).length;
        const parts = [count("add") && `${count("add")} new`, count("delete") && `${count("delete")} deleted`].filter(Boolean).join(", ");
        return { title: `Change ${changes.length} files?${parts ? ` ${parts}` : ""}`, detail: "", mono: true };
      }
      const kind = changes[0]?.kind;
      return { title: kind === "delete" ? "Delete this file?" : kind === "add" ? "Create this file?" : ask.tool === "Write" ? "Write this file?" : "Edit this file?", detail: str(i.file_path) || str(i.notebook_path), mono: true };
    }
    case "WebFetch":
    case "fetch_url":
    case "browser_open":
      return { title: "Fetch this page?", detail: str(i.url), mono: true };
    case "WebSearch":
    case "web_search":
      return { title: "Search the web?", detail: str(i.query), mono: false };
    case "ExitPlanMode":
      return { title: "Go ahead with this plan?", detail: str(i.plan), mono: false };
    default: {
      const input = Object.keys(i).length ? JSON.stringify(i, null, 2) : "";
      const own = ask.tool.match(/^mcp__tabs__(.+)$/)?.[1].replace(/_/g, " ");
      const host = hostOf(ask.site);
      const unknown = `${NO_SITE} It is ${i.tab != null ? `tab ${i.tab}` : "the tab this chat used last"}.`;
      if (own === "run script") return { title: `Run this script ${host ? `on ${host}` : "in your browser"}?`, detail: str(i.code), mono: true, caption: `${host ? "" : `${unknown} `}It can do anything you can do on that page.` };
      if (own === "upload file") return { title: `Upload these files to ${host ?? "a page in your browser"}?`, detail: Array.isArray(i.paths) ? i.paths.join("\n") : input, mono: true, caption: host ? undefined : unknown };
      if (own && ask.site !== undefined) {
        const title = stepTitle(ask);
        return { title, detail: input, mono: true, caption: title.endsWith("your browser?") ? NO_SITE : undefined };
      }
      if (own) return { title: "Use your signed in browser?", detail: input, mono: true, caption: `Your browser: ${own}` };
      const chrome = ask.tool.match(/^mcp__claude-in-chrome__(.+)$/)?.[1].replace(/_mcp$/, "").replace(/_/g, " ");
      if (chrome) return { title: "Use your signed in browser?", detail: input, mono: true, caption: `Claude in Chrome: ${chrome}` };
      const [, server, tool] = ask.tool.match(/^mcp__(.+?)__(.+)$/) ?? [];
      return { title: `Use ${server ? `${tool} from ${server}` : ask.tool}?`, detail: input || ask.description || "", mono: true, caption: input ? ask.description?.trim() : undefined };
    }
  }
}

export function askTitle(ask: ToolAsk): string {
  const command = ask.tool === "Bash" ? str(ask.input.command) : "";
  if (deletesFiles(command)) return "Allow a command that can delete files?";
  if (forcePushes(command)) return "Allow a command that can overwrite pushed work?";
  return describe(ask).title;
}
