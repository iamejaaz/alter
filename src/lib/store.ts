import { invoke } from "@tauri-apps/api/core";
import { keepAllLive } from "./liveText";
import { tailOf, withTail, withUnread, type Tail } from "./chatTail";
export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface Attachment {
  id: string;
  kind: "image" | "text" | "file";
  name: string;
  dataUrl?: string;
  text?: string;
  stored?: boolean;
  pasted?: boolean;
  path?: string;
  folder?: boolean;
  excerpt?: string;
  comment?: string;
}

export interface SentPage {
  title: string;
  site: string;
  cut: boolean;
  selection: boolean;
}

type LocalAgent = "codex" | "claude";

export interface Message {
  resume?: { goal?: boolean; corrected?: boolean; lost?: number; source: "automatic" | "manual"; userAt: number; scheduledAt: number };
  limitMessage?: string;
  followUpId?: string;
  localStepId?: string;
  output?: string;
  thought?: boolean;
  reasoning?: string;
  createdAt?: number;
  localReply?: LocalAgent;
  sessionPoint?: { session: string; at: string; folder: string | null; profile: Profile; project?: string };
  localUsage?: { session: string; model: string; used: number; capacity: number };
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  prompt?: string;
  undo?: string;
  skillText?: string;
  mode?: "ask";
  page?: SentPage;
  req?: string;
  autoFixPr?: string;
  goal?: boolean;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  toolResults?: { id: string; name: string; output: string }[];
  attachments?: Attachment[];
  pictures?: string[];
  peer?: { pid?: number; routeId?: string; name: string; dir: "in" | "out"; status?: string; msgId?: string }; // exchanged with a Claude Code session, not the model
  peerPrompt?: boolean;
  sentTo?: { pid?: number; routeId?: string; name: string; status?: string; msgId?: string };
  hidden?: boolean;
  woke?: boolean;
  failed?: string;
  failedBy?: LocalAgent;
  failedWoke?: boolean;
  stopped?: boolean;
  cutOff?: boolean;
  summary?: string;
  facts?: string[];
  factsRoom?: number;
  quote?: string; // the passage of an earlier answer this message replies to
  handoff?: { id: string; title: string; summary: string; failed?: boolean };
  needsClaudeCode?: boolean;
}

export interface PlanItem {
  text: string;
  status: "pending" | "in_progress" | "done" | "blocked";
}

export interface Conversation {
  worktree?: { source: string; branch: string };
  activeRun?: { id: string; start: number; mode: Mode; retry: boolean; connection?: string; model: string; effort?: string; speed?: string; folder?: string; checkpointId?: string; waiting?: boolean; goal?: boolean; routine?: boolean };
  goal?: import("./goal").Goal;
  checkpoint?: { id: string; folder: string };
  replaced?: { start: number } & Pick<Conversation, "messages" | "folder" | "handoffDone" | "taskSnapshot" | "plan" | "lastTokens" | "httpUsage" |
    "claudeSessionId" | "claudeAlterProfile" | "codexThreadId" | "codexAlterProfile">;
  taskSnapshot?: { runId: string; tasks: import("./api").AgentRun[]; cleared?: [string, string][] };
  bridge?: { room: string; other: string };
  followUps?: { id: string; runId: string; text: string; quote?: string; createdAt: number; uncertain?: boolean; from?: "panel" | "phone"; req?: string; page?: SentPage }[];
  queueHeld?: "limit" | "lost" | "stopped";
  limitEnds?: number;
  queue?: { autoFixPr?: string; goal?: boolean; after?: boolean; at?: number; text: string; quote?: string; expand?: boolean; display?: string; attachments?: Attachment[]; mode?: "ask"; from?: "panel" | "phone"; req?: string; page?: SentPage }[];
  panel?: true;
  plugin?: true;
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  claudeSessionId?: string; // Claude Code (local) session, for conversation continuity
  codexThreadId?: string;
  claudeAlterProfile?: Profile;
  codexAlterProfile?: Profile;
  connectionId?: string; // which connection this chat uses (per-chat, not global)
  model?: string; // resolved model for this chat (e.g. Claude Code sub-model)
  models?: Record<string, string>;
  modelSwitch?: { id: string; from: string; to: string; back: string; category?: string; closed?: boolean };
  effort?: Effort;
  speed?: string;
  mode?: Mode;
  pinned?: boolean;
  pinOrder?: number;
  snoozedUntil?: number;
  wokeAt?: number;
  archived?: boolean;
  keptAt?: number;
  cost?: import("./context").ChatCost;
  side?: { of: string; closed?: boolean };
  fork?: import("./forkChat").Fork;
  forkedFrom?: string;
  lastTokens?: number; // context tokens reported on the last turn
  httpUsage?: { connectionId: string; model: string; tokens: import("./api").HttpTokens; readAt: number };
  projectId?: string | null;
  folder?: string; // working folder this chat started in, used to group the sidebar
  routineId?: string; // this chat is one run of that routine, grouped under it in the sidebar
  edits?: { folder: string; files: string[] };
  prs?: string[];
  prsHidden?: string[];
  unread?: boolean;
  parentId?: string;
  importedFrom?: string;
  plan?: PlanItem[];
  asked?: { id: string; title?: string; options?: string[]; done?: boolean }[];
  codexPlan?: { thread?: string; items: PlanItem[] };
  lastAt?: number;
  handoffDone?: boolean;
  titled?: boolean;
  muted?: boolean;
  peer?: { pid: number; routeId?: string; name: string; auto?: boolean; left?: number; sentAt?: number }; // the local session this chat is paired with, picked with @
}

export interface Scheduled {
  editDraft?: string;
  createdChat?: boolean;
  resume?: { goal?: boolean; weekly?: boolean; lost?: number; pendingIds?: string[]; corrected?: boolean; provider?: "claude" | "codex"; alterProfile?: Profile; folder?: string; projectId?: string | null; connection: string; model: string; userAt: number; mode: Settings["mode"] };
  id: string;
  convId: string;
  text: string;
  quote?: string;
  at: number;
  peer?: { pid: number; routeId?: string; name: string };
}

export function whenLabel(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date())) / 86_400_000);
  if (diff === 0) return `today at ${time}`;
  if (diff === 1) return `tomorrow at ${time}`;
  return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} at ${time}`;
}

export function limitResetAt(text: string, now = Date.now()): number | null {
  if (!/limit/i.test(text)) return null;
  const m = text.trim().match(/resets?\s+(?:at\s+)?(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)(?:\s*\(([^()]+)\))?$/i);
  if (!m) return null;
  const h = Number(m[1]) % 12 + (m[3].toLowerCase() === "pm" ? 12 : 0);
  const target = String(h).padStart(2, "0") + ":" + (m[2] ?? "00");
  try {
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone: m[4], hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
    const start = Math.floor(now / 60000) * 60000;
    for (let t = start; t <= start + 300 * 60000; t += 60000) {
      if (clock.format(t) === target) return t + 60000;
    }
  } catch { return null; }
  return null;
}

export interface Project {
  id: string;
  name: string;
  folder?: string;
  instructions?: string;
  setup?: string;
  commands?: ProjectCommand[];
}

export interface ProjectCommand {
  id: string;
  name: string;
  command: string;
}

// Sentinel base URL that routes a connection to the local `claude` CLI instead of HTTP.
export const CLAUDE_CODE_URL = "claude-code://local";
export const isClaudeCodeUrl = (u: string) => u.startsWith("claude-code");
export const CODEX_URL = "codex://local";
export const isCodexUrl = (u: string) => u.startsWith("codex://");
export const isGeminiUrl = (u: string) => /generativelanguage\.googleapis\.com/i.test(u);
export const isLocalAgentUrl = (u: string) => isClaudeCodeUrl(u) || isCodexUrl(u);
export const usualEffort = (url: string): Effort | undefined => isLocalAgentUrl(url) ? "medium" : undefined;
export const effortAfterSwitch = (effort: Effort | undefined, from: string, to: string) => effort === usualEffort(from) ? usualEffort(to) : effort;

export type Mode = "auto" | "edits" | "ask" | "plan" | "chat";

export type Profile = boolean | number;
export const profileOf = (c?: { alterProfile?: Profile; apiKey?: string }): Profile => (!c?.apiKey && c?.alterProfile) || false;
export const profileName = (profile?: Profile) => !profile ? "Terminal" : profile === true ? "Alter profile" : `Alter profile ${profile}`;
export function freeProfile(connections: Connection[], baseUrl: string): Profile {
  const used = connections.filter((c) => c.baseUrl === baseUrl).map(profileOf);
  if (!used.includes(true)) return true;
  let number = 2;
  while (used.includes(number)) number++;
  return number;
}

export interface Connection {
  alterProfile?: Profile;
  env?: string;
  claudeInChrome?: boolean;
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

function localProviderName(c: Connection) {
  if (profileOf(c)) return `${isCodexUrl(c.baseUrl) ? "Codex" : "Claude Code"} (${profileName(c.alterProfile)})`;
  if (isCodexUrl(c.baseUrl)) return "Codex";
  return c.apiKey ? "Claude Code (API)" : "Claude Code";
}

export function connectionLabel(c: Connection) {
  if (!isLocalAgentUrl(c.baseUrl)) return c.name;
  const provider = localProviderName(c);
  return c.name && c.name !== provider ? `${c.name} · ${provider}` : provider;
}

export function connectionLabels(connections: Connection[]) {
  const same = (c: Connection, label: (x: Connection) => string) => connections.some((x) => x !== c && label(x) === label(c));
  const withModel = (c: Connection) => [connectionLabel(c), isLocalAgentUrl(c.baseUrl) ? "" : c.model].filter(Boolean).join(" · ");
  return new Map(connections.map((c) => {
    if (!same(c, connectionLabel)) return [c.id, connectionLabel(c)];
    if (!same(c, withModel) || isLocalAgentUrl(c.baseUrl)) return [c.id, withModel(c)];
    return [c.id, `${withModel(c)} · ${c.baseUrl.replace(/^https?:\/\//, "")}`];
  }));
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface Settings {
  backgroundRoutines?: boolean;
  whileRunning?: "send" | "queue";
  archiveAfter?: 7 | 30 | 90;
  resumeAfterLimit?: "off" | "session" | "all";
  baseUrl: string;
  apiKey: string;
  model: string;
  mode?: Mode;
  effort?: Effort; // reasoning effort — Claude Code --effort / HTTP reasoning_effort
  connections?: Connection[];
  activeConnectionId?: string;
  defaultConnectionId?: string;
  reproBenches?: Record<string, string>; // version -> existing bench folder (preferred)
  mariadbRootPassword?: string; // lets the agent auto-create a repro site (classic bench)
  // Frappe API creds — set so `fr` reads them from the env instead of the macOS
  // keychain (which prompts for a password every agent run).
  frappeSite?: string;
  frappeApiKey?: string;
  frappeApiSecret?: string;
  pluginValues?: Record<string, Record<string, string>>;
  agentBrowser?: boolean;
  activity?: "open" | "hidden";
  userBrowser?: boolean;
  notificationSound?: boolean;
  phoneAsk?: boolean;
  dictationWords?: string;
  dictationLanguage?: string;
  connectors?: Connector[];
  skillsOff?: string[];
}

export interface Connector {
  id: string;
  name: string;
  kind: "command" | "url";
  command?: string;
  args?: string;
  env?: string;
  url?: string;
  headers?: string;
  enabled: boolean;
  projectIds?: string[];
  codexOnly?: boolean;
}

export interface Login {
  agent: "claude" | "codex";
  alterProfile: Profile;
}

export interface AppSignin extends Login {
  app: string;
  state: "checking" | "waiting" | "connected" | "signedOut" | "notInstalled" | "error";
  message: string;
  before?: boolean;
}

export function textHash(text: string) {
  let hash = 0;
  for (const c of text) hash = (Math.imul(hash, 31) + c.codePointAt(0)!) >>> 0;
  return hash.toString(36);
}

export function connectorKey(name: string): string {
  const text = name.toLowerCase().trim();
  const key = text.replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "") || "connector";
  if (!/[^\x00-\x7f]/.test(text)) return key;
  return `${key}-${textHash(text)}`;
}

export const connectorLine = {
  headers: /^\s*([!#$%&'*+.^_`|~\w-]+)\s*:\s*(.+)$/,
  env: /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/,
};

export function connectorServers(list: Connector[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of list ?? []) {
    if (!c.enabled) continue;
    const key = connectorKey(c.name);
    if (key === "browser" || out[key]) continue;
    if (c.kind === "url") {
      const headers: Record<string, string> = {};
      for (const line of (c.headers ?? "").split("\n")) {
        const m = line.match(connectorLine.headers);
        if (m) headers[m[1]] = m[2].trim();
      }
      if (c.url?.trim()) out[key] = { type: "http", url: c.url.trim(), ...(Object.keys(headers).length ? { headers } : {}) };
      continue;
    }
    if (!c.command?.trim()) continue;
    const args = (c.args ?? "").match(/(?:"[^"]*"|'[^']*'|\S)+/g)?.map((a) => a.replace(/^([^"'=]*=)?(["'])(.*)\2$/, "$1$3")) ?? [];
    const env: Record<string, string> = {};
    for (const line of (c.env ?? "").split("\n")) {
      const m = line.match(connectorLine.env);
      if (m) env[m[1]] = m[2].trim();
    }
    out[key] = { command: c.command.trim(), args, ...(Object.keys(env).length ? { env } : {}) };
  }
  return out;
}

export const sameMemory = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export interface MemoryItem {
  id: string;
  text: string;
  createdAt: number;
}

export type Schedule =
  | { kind: "interval"; everyMinutes: number }
  | { kind: "daily"; time: string } // "HH:MM" local
  | { kind: "weekly"; time: string; days: number[] }; // 0=Sun … 6=Sat

export interface Routine {
  id: string;
  name: string;
  prompt: string;
  everyMinutes: number; // legacy / interval fallback
  schedule?: Schedule;
  connectionId?: string; // run on the connection it was created with
  model?: string;
  mode?: "ask" | "auto";
  projectId?: string;
  folder?: string;
  problem?: string;
  failed?: "failed" | "limited";
  keepChat?: boolean;
  chatId?: string;
  lastRun: number | null;
  since?: number;
  enabled: boolean;
}

export function routineProblem(connections: Connection[], id?: string) {
  const conn = connections.find((c) => c.id === id);
  if (!conn) return connections.length ? "Open this routine and choose a connection under Run on." : "Add a connection in Settings → Connections.";
  if (!isLocalAgentUrl(conn.baseUrl) && ((!conn.apiKey && !isLoopbackEndpoint(conn.baseUrl)) || !conn.model || !conn.baseUrl)) return "Complete this connection in Settings → Connections.";
  return "";
}

export function routineLabels(routines: Routine[]) {
  const groups = new Map<string, Routine[]>();
  for (const r of routines) {
    const key = r.name.trim().toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length > 1) group.forEach((r, i) => labels.set(r.id, `${r.name} (${i + 1})`));
  }
  return labels;
}

export function scheduleLabel(r: Routine): string {
  const s = r.schedule;
  if (!s || s.kind === "interval") {
    const minutes = s ? s.everyMinutes : r.everyMinutes;
    const [n, unit] = minutes % 60 ? [minutes, "minute"] : [minutes / 60, "hour"];
    return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
  }
  const [h, m] = s.time.split(":").map(Number);
  const time = new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (s.kind === "daily" || s.days.length === 7) return `every day at ${time}`;
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const d = [...s.days].sort((a, b) => a - b);
  const isWeekdays = d.length === 5 && d.every((x) => x >= 1 && x <= 5);
  return `every ${isWeekdays ? "weekday" : d.map((x) => names[x]).join(", ")} at ${time}`;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  instructions: string;
  off?: boolean;
  source?: { file: string; name: string; text: string };
}

export function isLoopbackEndpoint(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === "http:" || protocol === "https:") &&
      ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  } catch {
    return false;
  }
}

export const PROVIDER_PRESETS: Record<string, { baseUrl: string; models: string[]; alterProfile?: boolean }> = {
  DeepSeek: {
    baseUrl: "https://api.deepseek.com",
    models: ["deepseek-flash", "deepseek-v4-pro"],
  },
  OpenAI: { baseUrl: "https://api.openai.com/v1", models: [] },
  Ollama: { baseUrl: "http://localhost:11434/v1", models: [] },
  "LM Studio": { baseUrl: "http://localhost:1234/v1", models: [] },
  Gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    // gemini-flash-latest: free tier + vision. pro-preview needs billing.
    models: ["gemini-flash-latest", "gemini-3.1-pro-preview", "gemini-2.5-flash"],
  },
  "Claude API": {
    baseUrl: "https://api.anthropic.com/v1",
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
  },
  OpenRouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    // Free models — they share rate-limit pools, so keep a couple as fallbacks.
    models: [
      "z-ai/glm-5.3:free",
      "google/gemma-4-31b-it:free",
      "nvidia/nemotron-3.5-super-vl:free",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
    ],
  },
  "Claude Code (local)": {
    baseUrl: CLAUDE_CODE_URL,
    models: ["claude-code"],
  },
  "Claude Code (Alter profile)": {
    alterProfile: true,
    baseUrl: CLAUDE_CODE_URL,
    models: ["claude-code"],
  },
  "Claude Code (API)": {
    baseUrl: CLAUDE_CODE_URL,
    models: ["claude-code"],
  },
  "Codex (local)": {
    baseUrl: CODEX_URL,
    models: ["codex"],
  },
  "Codex (Alter profile)": {
    alterProfile: true,
    baseUrl: CODEX_URL,
    models: ["codex"],
  },
};

export const DEFAULT_SETTINGS: Settings = {
  baseUrl: PROVIDER_PRESETS.DeepSeek.baseUrl,
  apiKey: "",
  model: "deepseek-flash",
  mode: "auto",
};

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

type SavedChat = [size: number, chat: Conversation & { rev?: string }, tail: Tail | null];
interface ChatBase { rev: string; size: number; conv: Conversation }

let fileChats: Conversation[] = [];
let diskOrder: string[] = [];
let unreadChats = new Map<string, string>();
let chatBases: Map<string, ChatBase> | undefined;

const validChat = (c: Conversation) => typeof c?.id === "string" && Array.isArray(c.messages);

function openSaved([size, { rev, ...chat }, tail]: SavedChat, bases?: Map<string, ChatBase>): Conversation {
  if (rev && tail?.rev === rev) return withTail(chat, tail);
  if (rev) bases?.set(chat.id, { rev, size, conv: chat });
  return chat;
}

const OPEN_KEY = "alter.openChat";

export const keepOpenChat = (key: string) => {
  try { localStorage.setItem(OPEN_KEY, key); } catch {}
};

export function openChatKey(chats: Conversation[]): string {
  const key = localStorage.getItem(OPEN_KEY);
  if (key?.startsWith("new:")) return key;
  const chat = chats.find((c) => c.id === key && !c.archived) ?? chats.find((c) => !c.archived && !c.routineId);
  return chat?.id ?? `new:${localStorage.getItem("alter.activeProject") ?? ""}`;
}

export async function bootChats(showFirst: (chat?: Conversation) => void) {
  const index = await invoke<{ order: string[]; first: SavedChat | null } | null>("chat_index", { open: localStorage.getItem(OPEN_KEY) });
  if (!index) {
    const raw = await invoke<string | null>("load_conversations");
    const data = JSON.parse(raw ?? localStorage.getItem("alter.conversations") ?? "[]");
    if (!Array.isArray(data) || !data.every(validChat)) throw new Error("The saved chat list is invalid.");
    fileChats = data;
    return;
  }
  const first = index.first ? openSaved(index.first) : undefined;
  showFirst(first && openChatKey([first]) === first.id ? first : undefined);
  const order = [...new Set(index.order)];
  const chats: Conversation[] = [];
  const bases = new Map<string, ChatBase>();
  const unread = new Map<string, string>();
  for (let at = 0; at < order.length;) {
    const part = await invoke<{ read: number; chats: SavedChat[]; failed: [string, string][] }>("load_chats", { ids: order.slice(at) });
    if (!(part?.read > 0) || part.chats.length + part.failed.length !== part.read) throw new Error("The saved chats could not be read.");
    for (const saved of part.chats) chats.push(openSaved(saved, bases));
    for (const [id, reason] of part.failed) unread.set(id, reason);
    at += part.read;
  }
  fileChats = chats;
  diskOrder = order;
  unreadChats = unread;
  chatBases = bases;
  chatSaved = new Map(chats.map((c) => [c.id, c]));
}

let chatTimer: number | undefined;
let chatPending: Conversation[] | undefined;
let chatWriting = false;
let chatSaved = new Map<string, Conversation>();
let reportSave: (error: string | null) => void = () => {};
let saveFailed = false;

export const storedAttachment = (a: Attachment) => a.kind === "image" && a.stored ? { ...a, dataUrl: undefined } : a;
const storedMessages = (list: Message[]) => list.map((m) => m.attachments ? { ...m, attachments: m.attachments.map(storedAttachment) } : m);
const storedParts = (conv: Partial<Conversation>) => ({
  ...conv,
  ...(conv.queue && { queue: conv.queue.map((q) => ({ ...q, attachments: q.attachments?.map(storedAttachment) })) }),
  ...(conv.replaced && { replaced: { ...conv.replaced, messages: storedMessages(conv.replaced.messages) } }),
});

function encodeChat(conv: Conversation): { id: string; text: string; base?: ChatBase } {
  const base = conv.activeRun && chatBases?.get(conv.id);
  if (base) {
    const tail = tailOf(base.conv, conv);
    const text = JSON.stringify({ rev: base.rev, ...tail, set: storedParts(tail.set), messages: storedMessages(tail.messages) });
    if (text.length < Math.max(64_000, base.size / 4)) return { id: conv.id, text };
  }
  const rev = newId();
  const text = JSON.stringify({ ...storedParts(conv), ...(chatBases && { rev }), messages: storedMessages(conv.messages) });
  return { id: conv.id, text, base: { rev, size: text.length, conv } };
}

async function flushChats() {
  if (chatWriting || !chatPending) return;
  window.clearTimeout(chatTimer);
  chatTimer = undefined;
  const current = chatPending;
  chatPending = undefined;
  if (!current.length && !chatSaved.size) return;
  const snapshot = new Map(current.map((c) => [c.id, c]));
  const removed = [...chatSaved.keys()].filter((id) => !snapshot.has(id));
  const changed = current.filter((c) => chatSaved.get(c.id) !== c);
  const ids = [...snapshot.keys()];
  const saved = [...chatSaved.keys()];
  if (!changed.length && ids.length === saved.length && ids.every((id, i) => id === saved[i])) return reportSave(null);
  chatWriting = true;
  try {
    const writes = changed.map(encodeChat);
    for (const id of removed) chatBases?.delete(id);
    for (const w of writes) if (w.base) chatBases?.delete(w.id);
    await invoke("save_conversations", {
      order: withUnread(ids, diskOrder, new Set(unreadChats.keys())),
      changed: writes.filter((w) => w.base).map((w) => [w.id, w.text]),
      tails: writes.filter((w) => !w.base).map((w) => [w.id, w.text]),
      removed,
    });
    for (const w of writes) if (w.base) chatBases?.set(w.id, w.base);
    chatSaved = snapshot;
    reportSave(null);
    try {
      localStorage.removeItem("alter.conversations");
    } catch {}
  } catch (e) {
    chatPending ??= current;
    reportSave(String(e));
    chatTimer = window.setTimeout(flushChats, 5000);
  } finally {
    chatWriting = false;
    if (chatPending && chatTimer === undefined) chatTimer = window.setTimeout(flushChats, 250);
  }
}

function saveChatsFile(chats: Conversation[], report: typeof reportSave) {
  reportSave = error => {
    if (!error && !saveFailed) return;
    saveFailed = !!error;
    report(error);
  };
  const previous = chatPending ?? [...chatSaved.values()];
  chatPending = chats;
  if (chatWriting) return;
  if (previous.length !== chats.length || chats.some((c, i) =>
    c.queue !== previous[i]?.queue || c.followUps !== previous[i]?.followUps || !c.activeRun !== !previous[i]?.activeRun ||
    (c.messages.length !== previous[i]?.messages.length && !c.activeRun)
  )) {
    void flushChats();
  } else if (chatTimer === undefined) {
    chatTimer = window.setTimeout(flushChats, 800);
  }
}

window.addEventListener("pagehide", () => {
  keepAllLive();
  void flushChats();
});

function save(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const unsaved = new Set<string>();
let reportUnsaved: (full: boolean) => void = () => {};

function keep(key: string, value: unknown): boolean {
  const saved = save(key, value);
  if (saved === unsaved.has(key)) {
    if (saved) unsaved.delete(key);
    else unsaved.add(key);
    queueMicrotask(() => reportUnsaved(!!unsaved.size));
  }
  return saved;
}

export function remember(key: string, value?: string | null) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {}
}

const olderMode = "alter.olderChatMode";

export const storage = {
  loadSettings: () => {
    const s = load<Settings>("alter.settings", { ...DEFAULT_SETTINGS });
    const old = s as Settings & { reviewServerUrl?: string; reviewServerKey?: string; reviewServerSecret?: string; reviewServerProfile?: string; reviewServerSite?: string };
    delete old.reviewServerUrl;
    delete old.reviewServerKey;
    delete old.reviewServerSecret;
    delete old.reviewServerProfile;
    delete old.reviewServerSite;
    if (!s.connections) {
      const conn: Connection = {
        id: newId(),
        name: "Default",
        baseUrl: s.baseUrl,
        apiKey: s.apiKey,
        model: s.model,
      };
      s.connections = [conn];
      s.activeConnectionId = conn.id;
    }
    if (!s.connections.length) return { ...s, activeConnectionId: undefined, defaultConnectionId: undefined, baseUrl: "", model: "", apiKey: "" };
    if (!s.activeConnectionId || !s.connections.some((c) => c.id === s.activeConnectionId)) {
      s.activeConnectionId = s.connections[0].id;
    }
    if (!s.defaultConnectionId || !s.connections.some((c) => c.id === s.defaultConnectionId)) {
      s.defaultConnectionId = s.activeConnectionId;
    }
    s.connections = s.connections.map((c) => {
      if (!isLocalAgentUrl(c.baseUrl)) return c;
      const provider = localProviderName(c);
      return { ...c, name: c.name?.trim() || provider, model: c.model || (isCodexUrl(c.baseUrl) ? "codex" : "claude-code") };
    });
    return s;
  },
  saveSettings: (s: Settings) => keep("alter.settings", s),
  onUnsaved: (report: typeof reportUnsaved) => {
    reportUnsaved = report;
    report(!!unsaved.size);
  },
  loadAppSignins: () => load<Record<string, AppSignin>>("alter.appSignins", {}),
  saveAppSignins: (s: Record<string, AppSignin>) => save("alter.appSignins", s),
  loadConversations: () => {
    const mode = load<Conversation["mode"] | null>(olderMode, null) ?? load<Settings>("alter.settings", DEFAULT_SETTINGS).mode ?? "auto";
    save(olderMode, mode);
    const chats = fileChats.map((c) => c.mode ? c : { ...c, mode });
    for (const c of chats) if (chatSaved.has(c.id)) chatSaved.set(c.id, c);
    return chats;
  },
  unreadChats: () => unreadChats as ReadonlyMap<string, string>,
  saveConversations: saveChatsFile,
  retryChatSave: flushChats,
  async saveBeforeRestart() {
    for (let i = 0; chatWriting && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 50));
    await flushChats();
    if (chatWriting || chatPending) throw new Error("Chats are still saving. Try again in a moment.");
  },
  loadMemories: () => load<MemoryItem[]>("alter.memories", []),
  saveMemories: (m: MemoryItem[]) => keep("alter.memories", m),
  loadRoutines: () => load<Routine[]>("alter.routines", []),
  saveRoutines: (r: Routine[]) => keep("alter.routines", r),
  loadScheduled: () => load<Scheduled[]>("alter.scheduled", []),
  saveScheduled: (s: Scheduled[]) => keep("alter.scheduled", s),
  loadSkills: () => {
    const s = load<Skill[]>("alter.skills", []);
    if (s.length === 0 && !localStorage.getItem("alter.skillsSeeded")) {
      remember("alter.skillsSeeded", "1");
      return STARTER_SKILLS.map((k) => ({ ...k, id: newId() }));
    }
    return s;
  },
  saveSkills: (s: Skill[]) => keep("alter.skills", s),
  loadProjects: () => load<Project[]>("alter.projects", []),
  saveProjects: (p: Project[]) => keep("alter.projects", p),
};

export function newId(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

const STARTER_SKILLS: Omit<Skill, "id">[] = [
  {
    name: "PR description",
    description: "Write a short, clean PR description",
    instructions: [
      "Write a short PR description — no long paragraphs, no fluff, no preamble.",
      "Title needs a type prefix: feat: / fix: / refactor: / chore: etc.",
      "Never add AI/Claude attribution or Co-Authored-By footers.",
      "Keep exploit/vuln specifics out of public descriptions.",
      "Lead with the what and why in 1-2 lines; bullet the changes if needed. Link issues/PRs plainly.",
    ].join("\n"),
  },
  {
    name: "Commit message",
    description: "Terse conventional commit messages",
    instructions: [
      "Type-prefixed subject (feat:/fix:/refactor:/chore:), imperative, under ~70 chars.",
      "Body only if it adds signal — what changed and why, not how.",
      "No AI/Claude attribution, no Co-Authored-By.",
    ].join("\n"),
  },
];

export const IS_MAC = navigator.userAgent.includes("Mac");
export const IS_WINDOWS = navigator.userAgent.includes("Windows");

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .normalize()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, "-")
    .replace(/^-|-$/g, "");

export const builtInCommands = new Set([
  "new", "clear", "delete", "bridge", "btw", "handoff", "handoff-full", "usage", "compact", "auto", "edits",
  "ask", "plan", "chat", "folder", "attach", "routine", "routines", "settings", "goal",
]);

export const taskCommands = new Set(["bridge", "btw", "goal", "handoff", "handoff-full", "routine"]);

export function nearCommand(name: string) {
  return [...builtInCommands].find((c) => {
    let i = 0;
    while (i < name.length && name[i] === c[i]) i++;
    return name.slice(i + 1) === c.slice(i + 1) || name.slice(i + 1) === c.slice(i) || name.slice(i) === c.slice(i + 1) ||
      (name[i] === c[i + 1] && name[i + 1] === c[i] && name.slice(i + 2) === c.slice(i + 2));
  });
}

export function skillCommands(skills: Pick<Skill, "name">[]) {
  const slugs = skills.map((s) => slugify(s.name));
  const reserved = new Set([...builtInCommands, ...slugs]);
  const used = new Set(builtInCommands);
  return slugs.map((slug) => {
    let command = slug;
    if (!slug || used.has(slug)) {
      const base = slug ? `${slug}-skill` : "skill";
      command = base;
      for (let i = 2; reserved.has(command) || used.has(command); i++) command = `${base}-${i}`;
    }
    used.add(command);
    return command;
  });
}
