import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { transcriptOf, withoutTaskState } from "./api";
import type { HandoffModel } from "./handoffModel";
import { savedMessages } from "./importChats";
import type { Attachment, Conversation, Project } from "./store";

export type Peer = { pid: number; routeId?: string; sessionId?: string; name: string; status: string; cwd: string };

export type Mention =
  | { kind: "session"; peer: Peer }
  | { kind: "model"; model: HandoffModel }
  | { kind: "file"; path: string }
  | { kind: "chat"; chat: Conversation }
  | { kind: "project"; project: Project };

export function mentionAt(text: string, pos: number) {
  if (!text.includes("@") || (pos < text.length && !/\s/.test(text[pos]))) return;
  const query = /(?:^|[\s(])@([^\s@]*)$/.exec(text.slice(0, pos))?.[1];
  return query === undefined ? undefined : { query, start: pos - query.length - 1 };
}

const has = (text: string, query: string) => text.toLowerCase().includes(query.toLowerCase());

export function useMentions(query: string | undefined, folder: string | null, chats: Conversation[], projects: Project[], activeId: string | null, sessions: Peer[]): { found: Mention[]; pending: boolean; searching: boolean } {
  const [files, setFiles] = useState<string[]>([]);
  const [answers, setAnswers] = useState(0);
  const [answered, setAnswered] = useState("");
  const [searched, setSearched] = useState("");
  const shown = useRef<Mention[]>([]);
  const search = query === undefined || !folder ? "" : `${folder}\n${query}`;
  const listed = useRef<string | null>(null);
  const searching = useRef(false);
  const wanted = useRef({ query, folder });
  wanted.current = { query, folder };
  useEffect(() => {
    if (query === undefined || !folder) {
      listed.current = null;
      setFiles(prev => prev.length ? [] : prev);
      return;
    }
    if (searching.current) return;
    searching.current = true;
    const fresh = listed.current !== folder;
    listed.current = folder;
    const show = (found: string[]) => {
      searching.current = false;
      const now = wanted.current;
      if (now.query !== undefined && now.folder === folder) setFiles(found);
      if (now.query !== query || now.folder !== folder) setAnswers(n => n + 1);
      else {
        setAnswered(`${folder}\n${query}`);
        setSearched(`${folder}\n${query}`);
      }
    };
    void invoke<string[]>("mention_files", { folder, query, fresh }).then(show, () => show([]));
  }, [query, folder, answers]);
  useEffect(() => {
    setSearched("");
    if (!search) return setAnswered("");
    const timers = [setTimeout(() => setAnswered(search), 100), setTimeout(() => setSearched(search), 1000)];
    return () => timers.forEach(clearTimeout);
  }, [search]);
  if (query === undefined) return { found: shown.current = [], pending: false, searching: false };
  if (answered !== search) return { found: shown.current, pending: true, searching: true };
  const starts = (name: string) => !!query && name.toLowerCase().startsWith(query.toLowerCase());
  const groups = [
    sessions.filter(p => p.sessionId && has(p.name, query))
      .map(peer => ({ first: starts(peer.name), option: { kind: "session", peer } as Mention })),
    chats.filter(c => c.id !== activeId && !c.archived && !c.peer && c.messages.length && has(c.title, query))
      .map(chat => ({ first: starts(chat.title), option: { kind: "chat", chat } as Mention })),
    projects.filter(p => p.folder && has(p.name, query))
      .map(project => ({ first: starts(project.name), option: { kind: "project", project } as Mention })),
  ].map(found => ({ first: found.some(f => f.first), options: found.sort((a, b) => +b.first - +a.first).slice(0, 5).map(f => f.option) }));
  const named = (first: boolean) => groups.filter(g => g.first === first).flatMap(g => g.options);
  shown.current = [
    ...named(true),
    ...files.filter(path => has(path, query.replace(/^\.\//, ""))).slice(0, groups.some(g => g.options.length) ? 5 : 12)
      .map((path): Mention => ({ kind: "file", path })),
    ...named(false),
  ];
  return { found: shown.current, pending: false, searching: searched !== search };
}

export const quoted = (path: string) => /\s/.test(path) ? `"${path}"` : path;

export function chatAttachment(chat: Conversation): Attachment | undefined {
  const messages = withoutTaskState(chat.messages);
  const text = transcriptOf(messages, 60000, false);
  if (!text.trim()) return;
  return {
    id: `chat-${chat.id}`, kind: "text", name: chat.title, text,
    excerpt: text === transcriptOf(messages, Infinity, false) ? "Text of this chat" : "Part of this chat",
  };
}

export async function sessionAttachment(peer: Peer): Promise<Attachment> {
  const messages = await savedMessages("claude", peer.sessionId!).catch(e => {
    throw typeof e === "string" && e.startsWith("This conversation ") ? "That session has no saved text to share yet." : e;
  });
  const text = transcriptOf(messages, 60000, false);
  if (!text.trim()) throw "That session has no saved text to share yet.";
  return {
    id: `session-${peer.sessionId}`, kind: "text", name: peer.name, text,
    excerpt: "Latest part of this Claude Code session",
  };
}
