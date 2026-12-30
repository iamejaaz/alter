import { invoke } from "@tauri-apps/api/core";
import type { ToolAsk } from "./api";
import { hasWords } from "./chatSearch";
import { isFolderGone } from "./folderGone";
import { createDesk, cut, notReady, Refused, SKIPPED, type PanelRequest, type Queued, type StartApp } from "./panelRequests";
import { onPhone } from "./onPhone";
import { givenAnswers, olderOf, phoneCardOf, phoneViewOf, rawOf } from "./phoneChat";
import { usualEffort, type Conversation, type Mode } from "./store";

export interface PhoneApp extends StartApp {
  mode: (chat: Conversation) => Mode;
  modeName: (mode: Mode) => string;
  askFirst: boolean;
  project: (chat: Conversation) => string;
  projects: { id: string; name: string; folder?: string }[];
}

const LISTED = 50;
const WORKING = 20;
const GONE = "This chat is not in Alter any more.";

export function createPhone(now: () => PhoneApp) {
  const askIds = new WeakMap<ToolAsk, string>();
  const askId = (ask: ToolAsk) => {
    const id = askIds.get(ask) ?? crypto.randomUUID();
    askIds.set(ask, id);
    return id;
  };
  const chatOf = (id = "") => {
    const chat = now().chats.find(c => c.id === id);
    if (!chat || !onPhone(chat)) throw new Refused("unknown_chat", GONE);
    return chat;
  };
  const modeOf = (chat: Conversation): Mode => {
    const mode = now().mode(chat);
    return now().askFirst && (mode === "auto" || mode === "edits") ? "ask" : mode;
  };
  const forced = (chat: Conversation) => modeOf(chat) !== now().mode(chat);
  const connected = (chat: Conversation) => now().connections.some(c => !chat.connectionId || c.id === chat.connectionId);
  const known = (chats: string[]) => invoke("panel_known", { chats, who: "phone" });

  const seen = (chat: Conversation) => {
    const app = now();
    const job = app.jobs[chat.id];
    return [chat, app.asks[chat.id], job?.step, job?.thinking, app.running(chat.id), app.live(chat.id), connected(chat), app.errors[chat.id], app.notices[chat.id], modeOf(chat), forced(chat)];
  };
  const view = (chat: Conversation) => {
    const app = now();
    const { id } = chat;
    const job = app.jobs[id];
    return phoneViewOf({
      chat, cards: (app.asks[id] ?? []).map(ask => phoneCardOf(ask, askId(ask), app.folder(id))), running: app.running(id), live: app.live(id),
      step: job?.thinking ? "Thinking" : job?.step, error: app.errors[id], notice: app.notices[id], connected: connected(chat), mode: modeOf(chat), forced: forced(chat),
    });
  };
  const stateOf = (chat: Conversation) => {
    const app = now();
    if (app.asks[chat.id]?.length) return "waiting";
    if (app.running(chat.id)) return "working";
    return app.errors[chat.id] || chat.messages.filter(m => m.role === "user" && !m.hidden).pop()?.failed ? "failed" : "idle";
  };

  const at = (c: Conversation) => {
    let i = c.messages.length - 1;
    while (i >= 0 && (c.messages[i].role !== "user" || c.messages[i].hidden)) i--;
    return Math.max(c.lastAt ?? c.createdAt, c.messages[i]?.createdAt ?? 0);
  };
  const ordered = () => now().chats.filter(onPhone).sort((a, b) => at(b) - at(a) || (a.id < b.id ? 1 : -1));
  const rows = async (chats: Conversation[], last?: Conversation) => {
    await known(chats.map(c => c.id));
    return {
      chats: chats.map(c => ({
        chat: c.id, title: c.title, at: at(c), state: stateOf(c), unread: !!c.unread, pinned: !!c.pinned, project: now().project(c), mode: modeOf(c),
      })),
      next: last ? `${at(last)}:${last.id}` : "",
    };
  };

  const list = () => {
    const all = ordered();
    return rows(all.filter((c, i) => i < LISTED || c.pinned || now().asks[c.id]?.length), all.length > LISTED ? all[LISTED - 1] : undefined);
  };

  const chats = (r: PanelRequest) => {
    const find = (r.find ?? "").trim().toLowerCase();
    const [, time, id] = /^(\d+):(.+)$/.exec(r.after ?? "") ?? [];
    if (r.after && !id) throw new Refused("bad_request");
    const all = ordered().filter(c => (!id || at(c) < +time || (at(c) === +time && c.id < id)) && hasWords(c.title, find));
    return rows(all.slice(0, LISTED), all.length > LISTED ? all[LISTED - 1] : undefined);
  };

  async function open(r: PanelRequest) {
    const { id } = chatOf(r.chat);
    await known([id]);
    await desk.publishNow(id);
    return {};
  }

  const itemOf = (r: PanelRequest, mode: Mode): Queued => {
    const text = r.text ?? "";
    if (!text.trim()) throw new Refused("bad_request");
    const plain = /^\s*\//.test(text);
    return { text: plain ? `Message: ${text}` : text, display: plain ? text : undefined, mode: mode === "ask" || now().askFirst ? "ask" : undefined, from: "phone", req: r.id, at: Date.now() };
  };
  const noStart = () => {
    const connection = now().usual;
    return connection ? notReady(now(), connection, "in Alter on your Mac") : "Alter has no connection yet. Add one under Settings, Connections in Alter on your Mac.";
  };

  const projects = () => ({ projects: now().projects.map(p => ({ id: p.id, name: cut(p.name, 200) })), blocked: noStart() });

  async function start(r: PanelRequest) {
    const { id } = r;
    const started = { chat: id, how: "started" };
    if (now().chats.some(c => c.id === id)) {
      chatOf(id);
      return started;
    }
    if (now().unread.has(id)) throw new Refused("unknown_chat", GONE);
    if (now().chats.filter(c => now().running(c.id) || (c.queue?.length && !c.queueHeld)).length >= WORKING) throw new Refused("busy", "Many chats are working already. Wait until one is done.");
    const item = itemOf(r, "ask");
    const project = r.project ? now().projects.find(p => p.id === r.project) : undefined;
    if (r.project && !project) throw new Refused("unknown_project", "This project is not in Alter any more. Choose another one.");
    if (project?.folder && await isFolderGone(project.folder)) throw new Refused("folder_gone", "The folder of this project was moved or deleted. Choose it again in Alter on your Mac, or choose another project.");
    const blocked = noStart();
    const connection = now().usual;
    if (blocked || !connection) throw new Refused("no_connection", blocked);
    await known([id]);
    now().add({
      id, title: cut(r.text ?? "", 40), messages: [], createdAt: Date.now(), connectionId: connection.id, model: connection.model, effort: usualEffort(connection.baseUrl),
      mode: "ask", projectId: project?.id ?? null, folder: project?.folder, queue: [item],
    });
    now().title(id, r.text ?? "", connection.id);
    await desk.publishNow(id);
    return started;
  }

  async function send(r: PanelRequest) {
    const chat = chatOf(r.chat);
    const { id } = chat;
    if (chat.queue?.some(q => q.req === r.id)) return { how: "queued" };
    if (chat.messages.some(m => m.req === r.id)) return { how: "started" };
    if (!r.text?.trim()) throw new Refused("bad_request");
    if (!connected(chat)) throw new Refused("no_connection", "The connection of this chat was removed. Open Alter on your Mac and choose another one.");
    const mode = modeOf(chat);
    if (r.mode !== mode) throw new Refused("mode", `This chat is now in ${now().modeName(mode)}. Send again?`, { mode });
    const item = { ...itemOf(r, mode), after: true };
    if (chat.snoozedUntil) now().update(id, c => ({ ...c, snoozedUntil: undefined }));
    const working = now().running(id) || (!!chat.queue?.length && !chat.queueHeld);
    const paused = !working && chat.queueHeld === "stopped" && !!chat.queue?.length && chat.queue.every(q => q.from === "phone");
    if (working || paused) now().update(id, c => ({ ...c, queue: [...(c.queue ?? []), item], ...(paused && { queueHeld: undefined }) }));
    else now().send(id, item);
    await known([id]);
    await desk.publishNow(id);
    return { how: working || paused ? "queued" : "started" };
  }

  async function stop(r: PanelRequest) {
    const chat = chatOf(r.chat);
    if (!now().running(chat.id) || chat.activeRun?.id !== r.run) throw new Refused("gone", "This answer already ended.");
    now().stop(chat.id);
    const mine = (item: { from?: string }) => item.from === "phone";
    const unsent = await new Promise<string[]>(done => now().updateLater(chat.id, c => {
      done((c.queue ?? []).filter(mine).map(q => q.display ?? q.text));
      const queue = c.queue?.filter(q => !mine(q));
      return { ...c, queue: queue?.length ? queue : undefined, queueHeld: queue?.length ? c.queueHeld : undefined };
    }));
    return { unsent };
  }

  function answer(r: PanelRequest) {
    const { id } = chatOf(r.chat);
    const ask = now().asks[id]?.find(a => askId(a) === r.ask);
    if (!ask) throw new Refused("gone", "Already answered.");
    const folder = now().folder(id);
    const card = phoneCardOf(ask, askId(ask), folder);
    const allow = r.allow === true;
    if ((allow || r.raw !== undefined) && r.raw !== rawOf(ask, folder)) {
      void desk.publishNow(id);
      throw new Refused("changed", "This step changed. Read it again.");
    }
    if (allow && !card.here) throw new Refused("not_here", "Open this step on the Mac.");
    let response: Record<string, unknown> = { behavior: "deny", message: card.kind === "question" ? "The user skipped the question. Use your best judgment and say what you assumed." : "The user denied this action." };
    if (allow) {
      const answers = card.kind === "question" && Object.fromEntries(Object.entries(givenAnswers(ask, r.answers)).map(([question, said]) => [question, said || SKIPPED]));
      response = { behavior: "allow", updatedInput: answers ? { ...ask.input, answers } : ask.input };
    }
    if (!now().respond(id, ask, response)) throw new Refused("gone", "Already answered.");
    return {};
  }

  const desk = createDesk({
    who: "phone", now, ours: onPhone, seen, view,
    actions: {
      list, chats, projects, open, new: start, send, stop, answer,
      older: r => ({ messages: olderOf(chatOf(r.chat), r.before ?? 0, now().live(r.chat!)) }),
    },
  });
  return desk;
}
export type Phone = ReturnType<typeof createPhone>;
