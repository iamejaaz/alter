import { invoke } from "@tauri-apps/api/core";
import type { ToolAsk } from "./api";
import { allowKey, cardOf, mayAnswer, pageOrigin, sentPage, viewOf, withPage, withoutPage, type PanelPage } from "./panelChat";
import { isCodexUrl, isLocalAgentUrl, isLoopbackEndpoint, usualEffort, type Connection, type Conversation } from "./store";

type Fields = {
  chat?: string; text?: string; page?: PanelPage; connection?: string; model?: string; plugin?: unknown;
  ask?: string; allow?: boolean; forChat?: boolean; answers?: Record<string, string>;
  prompt?: string; shown?: string; title?: string;
  mode?: string; run?: string; raw?: string; before?: number; project?: string; find?: string; after?: string;
};
export type PanelRequest = { id: string; do: string } & Fields;
export type PanelInbox = { requests?: PanelRequest[]; watched?: string[] } | null;
export type Queued = NonNullable<Conversation["queue"]>[number];
type Choice = { id: string; label: string };

export interface DeskApp {
  chats: Conversation[];
  connections: Connection[];
  asks: Record<string, ToolAsk[]>;
  jobs: Record<string, { step?: string; thinking?: boolean }>;
  errors: Record<string, string>;
  notices: Record<string, string>;
  running: (chat: string) => boolean;
  live: (chat: string) => string | undefined;
  folder: (chat: string) => string | undefined;
  updateLater: (chat: string, change: (c: Conversation) => Conversation) => void;
  update: (chat: string, change: (c: Conversation) => Conversation) => void;
  send: (chat: string, item: Queued) => void;
  stop: (chat: string) => void;
  respond: (chat: string, ask: ToolAsk, response: Record<string, unknown>) => boolean;
}

export interface StartApp extends DeskApp {
  unread: ReadonlyMap<string, string>;
  usual: Connection | undefined;
  label: (c: Connection) => string;
  signedOut: (c: Connection) => boolean;
  add: (chat: Conversation) => void;
  title: (chat: string, text: string, connection: string) => void;
}

export interface PanelApp extends StartApp {
  tabs: boolean;
  models: (c: Connection) => Promise<Choice[]>;
  setModel: (chat: string, model: string) => void;
  followUp: (chat: string, item: Queued) => Promise<boolean> | undefined;
  show: (chat?: string) => void;
}

const FAILURES = {
  bad_request: "This request is not valid.",
  unknown_chat: "This chat is not in Alter any more.",
  no_connection: "This chat's connection was removed. Start a new chat.",
  has_folder: "This chat now works in a folder. Go on in Alter.",
  not_new: "A plugin button needs a new chat.",
  gone: "This question was already answered.",
  not_here: "This is too long to show here. Open it in Alter.",
  not_for_chat: "This can only be allowed once.",
  too_many: "Three panel chats are already working. Wait for one to finish.",
  no_answer: "Alter did not answer in time. Try again.",
};
export class Refused extends Error {
  constructor(public code: string, text = FAILURES[code as keyof typeof FAILURES], public more?: Record<string, unknown>) {
    super(text);
  }
}

export const SKIPPED = "Skipped. Use your best judgment and say what you assumed.";
export const cut = (text: string, size: number) => text.replace(/\s+/g, " ").trim().slice(0, size);
const codexProblem = () => invoke<string>("panel_codex").then(text => text || "").catch(() => "This Codex cannot limit what a panel chat reads. Update Codex to use it here.");

export const notReady = (app: StartApp, c: Connection, place = "in Alter") => {
  if (app.signedOut(c)) return `${app.label(c)} is not signed in. Sign in under Settings, Connections ${place}.`;
  const ready = isLocalAgentUrl(c.baseUrl) || (c.model && c.baseUrl && (c.apiKey || isLoopbackEndpoint(c.baseUrl)));
  return ready ? "" : `Complete this connection under Settings, Connections ${place}.`;
};

export function createDesk<App extends DeskApp>({ who, now, ours, view, seen, actions }: {
  who?: "phone";
  now: () => App;
  ours: (chat: Conversation) => boolean;
  seen: (chat: Conversation) => unknown[];
  view: (chat: Conversation) => { chat: string };
  actions: Record<string, (r: PanelRequest) => unknown>;
}) {
  let watched = new Set<string>();
  const opened = new Set<string>();
  const published = new Map<string, unknown[]>();
  const turns = new Map<string, Promise<unknown>>();
  let passing: Promise<void> | undefined;
  let next: Promise<void> | undefined;
  let typing: number | undefined;
  let typedAt = 0;
  const call = (name: string, args: Record<string, unknown>) => invoke(name, who ? { ...args, who } : args);

  async function publishOne(id: string) {
    const chat = now().chats.find(c => c.id === id);
    if (!chat || !ours(chat)) {
      if (who && published.delete(id)) await call("panel_publish", { view: { chat: id, gone: true } });
      return;
    }
    const values = seen(chat);
    if (published.get(id)?.every((value, i) => value === values[i])) return;
    published.set(id, values);
    await call("panel_publish", { view: view(chat) }).catch(() => published.delete(id));
  }
  const pass = async () => {
    const ids = new Set([...watched, ...opened]);
    opened.clear();
    for (const id of ids) await publishOne(id).catch(() => {});
  };
  const publish = (): Promise<void> => {
    if (!passing) return passing = pass().finally(() => { passing = undefined; });
    return next ??= passing.then(() => {
      next = undefined;
      return publish();
    });
  };
  async function handle(r: PanelRequest) {
    let result: unknown;
    try {
      const action = Object.keys(actions).includes(r.do) && actions[r.do];
      if (!action) throw new Refused("bad_request");
      result = { ok: await action(r) };
    } catch (e) {
      const { code, message, more } = e instanceof Refused ? e : new Refused("no_answer");
      result = { error: message, code, ...more };
    }
    await call("panel_done", { id: r.id, result }).catch(() => {});
  }
  return {
    publishNow(id: string) {
      opened.add(id);
      published.delete(id);
      return publish();
    },
    take(inbox: PanelInbox) {
      watched = new Set(inbox?.watched ?? []);
      for (const request of inbox?.requests ?? []) {
        const chat = request.chat;
        const before = chat && turns.get(chat);
        const work = before ? before.then(() => handle(request)) : handle(request);
        if (!chat) continue;
        turns.set(chat, work);
        void work.then(() => { if (turns.get(chat) === work) turns.delete(chat); });
      }
      if (watched.size) void publish();
    },
    changed() {
      if (watched.size) void publish();
    },
    typed() {
      if (!watched.size) return;
      const write = () => {
        clearTimeout(typing);
        typing = undefined;
        typedAt = Date.now();
        void publish();
      };
      if (Date.now() - typedAt >= 100) write();
      else typing ??= window.setTimeout(write, 100);
    },
    watches: (chat: string) => watched.has(chat),
  };
}

export function createPanel(now: () => PanelApp) {
  const starting = new Set<string>();
  const allowed = new Map<string, Set<string>>();
  const origins = new Map<string, string>();
  const askIds = new WeakMap<ToolAsk, string>();

  const chatOf = (id = "") => now().chats.find(c => c.id === id);
  const panelChat = (id = "") => {
    const chat = chatOf(id);
    if (!chat?.panel) throw new Refused("unknown_chat");
    return chat;
  };
  const askId = (ask: ToolAsk) => {
    const id = askIds.get(ask) ?? crypto.randomUUID();
    askIds.set(ask, id);
    return id;
  };
  const cardFor = (chat: string, ask: ToolAsk) => cardOf(ask, askId(ask), now().folder(chat));
  const connectionOf = (chat: Conversation) => now().connections.find(c => c.id === chat.connectionId);
  const working = (chat: Conversation) => now().running(chat.id) || (!!chat.queue?.length && !chat.queueHeld && !!connectionOf(chat));

  const offReason = async (c: Connection) => {
    if (isCodexUrl(c.baseUrl)) {
      const problem = await codexProblem();
      if (problem) return problem;
    }
    return notReady(now(), c);
  };

  const seen = (chat: Conversation) => {
    const app = now();
    const job = app.jobs[chat.id];
    return [chat, app.asks[chat.id], job?.step, job?.thinking, working(chat), app.live(chat.id), connectionOf(chat), app.errors[chat.id], app.notices[chat.id]];
  };
  const view = (chat: Conversation) => {
    const app = now();
    const id = chat.id;
    const job = app.jobs[id];
    const connection = connectionOf(chat);
    return viewOf({
      chat, cards: (app.asks[id] ?? []).map(ask => cardFor(id, ask)), running: working(chat), live: app.live(id),
      step: job?.thinking ? "Thinking" : job?.step, error: app.errors[id], notice: app.notices[id],
      connected: !!connection, model: chat.model ?? connection?.model ?? "",
    });
  };

  async function home() {
    const app = now();
    const connections = await Promise.all(app.connections.map(async c => {
      const off = await offReason(c);
      return { id: c.id, label: app.label(c), off, models: off ? [] : await app.models(c) };
    }));
    const at = (c: Conversation) => c.lastAt ?? c.createdAt;
    const recent = app.chats.filter(c => c.panel && !c.side && !c.archived).sort((a, b) => at(b) - at(a)).slice(0, 20)
      .map(c => ({ chat: c.id, title: c.title, at: at(c), running: working(c) }));
    return { recent, connections, usual: { connection: app.usual?.id ?? "", model: app.usual?.model ?? "" } };
  }

  async function send(r: PanelRequest) {
    const id = r.chat ?? "";
    const old = chatOf(id);
    if (!id || (old && !old.panel) || now().unread.has(id)) throw new Refused("unknown_chat");
    if (old && r.plugin) throw new Refused("not_new");
    const connection = old ? connectionOf(old) : r.connection ? now().connections.find(c => c.id === r.connection) : now().usual;
    if (!connection) throw new Refused("no_connection");
    if (old?.folder) throw new Refused("has_folder");
    const off = await offReason(connection);
    if (off) throw new Refused("not_here_model", off);
    const busy = new Set([...starting, ...now().chats.filter(c => c.panel && working(c)).map(c => c.id)]);
    if (!busy.has(id) && busy.size >= 3) throw new Refused("too_many");

    const asked = old?.plugin ? old.messages.filter(m => m.role === "user" && !m.hidden).pop() : undefined;
    const text = r.prompt ?? (asked?.failed && asked.prompt && asked.content === r.text ? withoutPage(asked.prompt) : r.text) ?? "";
    const shown = r.shown ?? r.text ?? "";
    if (!text.trim()) throw new Refused("bad_request");
    const tools = now().tabs && !/generativelanguage\.googleapis\.com/i.test(connection.baseUrl);
    const prompt = withPage(text, r.page, tools);
    const item: Queued = { text: prompt, display: prompt === shown ? undefined : shown, mode: "ask", from: "panel", page: sentPage(r.page), at: Date.now() };
    const origin = pageOrigin(r.page);
    if (origin) {
      if (origins.has(id) && origins.get(id) !== origin) allowed.delete(id);
      origins.set(id, origin);
    }
    const model = r.model || old?.model || connection.model;
    if (!old) {
      starting.add(id);
      try {
        await invoke("panel_known", { chats: [id] });
        now().add({
          id, title: r.title ?? cut(shown, 40), titled: r.title ? true : undefined, messages: [], createdAt: Date.now(),
          connectionId: connection.id, model, effort: usualEffort(connection.baseUrl),
          mode: "ask", projectId: null, panel: true, plugin: r.plugin ? true : undefined, queue: [item],
        });
      } finally {
        starting.delete(id);
      }
      if (!r.title) now().title(id, r.page?.title ? `${shown}\n\nThe page: ${r.page.title}` : shown, connection.id);
      await publishNow(id);
      return { chat: id, how: "started" };
    }
    if (old.model !== model) now().setModel(id, model);
    if (old.snoozedUntil) now().update(id, c => ({ ...c, snoozedUntil: undefined }));
    const chat = panelChat(id);
    let how = "started";
    if (!working(chat) && chat.queueHeld === "stopped" && chat.queue?.length && chat.queue.every(q => q.from === "panel")) {
      how = "queued";
      now().update(id, c => ({ ...c, queue: [...(c.queue ?? []), item], queueHeld: undefined }));
    } else if (!working(chat)) now().send(id, item);
    else {
      const early = isLocalAgentUrl(connection.baseUrl) ? now().followUp(id, item) : undefined;
      if (early) how = await early ? "followed" : "queued";
      else {
        how = "queued";
        const plain = !isLocalAgentUrl(connection.baseUrl) && !item.display && chat.activeRun?.mode === "ask" && chat.activeRun.model === model;
        now().update(id, c => ({ ...c, queue: [...(c.queue ?? []), plain ? { ...item, mode: undefined } : item] }));
      }
    }
    await publishNow(id);
    return { chat: id, how };
  }

  async function stop(r: PanelRequest) {
    const id = panelChat(r.chat).id;
    now().stop(id);
    const mine = (item: { from?: string }) => item.from === "panel";
    const unsent = await new Promise<string[]>(done => now().updateLater(id, c => {
      done([...(c.followUps ?? []).filter(mine).map(f => f.text), ...(c.queue ?? []).filter(mine).map(q => q.display ?? q.text)]);
      const queue = c.queue?.filter(q => !mine(q));
      return { ...c, followUps: c.followUps?.filter(f => !mine(f)), queue: queue?.length ? queue : undefined, queueHeld: queue?.length ? c.queueHeld : undefined };
    }));
    return { ok: true, unsent };
  }

  function answer(r: PanelRequest) {
    const id = panelChat(r.chat).id;
    const ask = now().asks[id]?.find(a => askId(a) === r.ask);
    if (!ask) throw new Refused("gone");
    const card = cardFor(id, ask);
    const may = mayAnswer(card, { allow: r.allow === true, forChat: r.forChat });
    if (may !== "ok") throw new Refused(may);
    let response: Record<string, unknown> = { behavior: "deny", message: card.kind === "question" ? "The user skipped the question. Use your best judgment and say what you assumed." : "The user denied this action." };
    if (r.allow === true) {
      const answers = card.kind === "question" && Object.fromEntries(card.questions.map(q => [q.question, String(r.answers?.[q.question] ?? "").trim() || SKIPPED]));
      response = { behavior: "allow", updatedInput: answers ? { ...ask.input, answers } : ask.input };
    }
    if (!now().respond(id, ask, response)) throw new Refused("gone");
    if (r.allow === true && r.forChat) allowed.set(id, new Set([...(allowed.get(id) ?? []), allowKey(id, ask)]));
    return { ok: true };
  }

  const publishNow = (id: string): Promise<void> => desk.publishNow(id);
  const desk = createDesk({
    now, seen, view, ours: chat => !!chat.panel,
    actions: {
      home, send, stop, answer,
      open: r => publishNow(panelChat(r.chat).id).then(() => ({ ok: true })),
      show: r => {
        now().show(r.chat);
        return { ok: true };
      },
    },
  });

  return {
    take: desk.take, changed: desk.changed, typed: desk.typed, watches: desk.watches,
    fits: (chat: string, ask: ToolAsk) => cardFor(chat, ask).here,
    allowed: (chat: string, ask: ToolAsk) => !!allowed.get(chat)?.has(allowKey(chat, ask)),
  };
}
export type Panel = ReturnType<typeof createPanel>;
