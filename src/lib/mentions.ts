import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { transcriptOf, withoutTaskState } from "./api";
import type { HandoffModel } from "./handoffModel";
import type { Attachment, Conversation, Project } from "./store";

export type Peer = { pid: number; routeId?: string; name: string; status: string; cwd: string };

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

export function useMentions(query: string | undefined, folder: string | null, chats: Conversation[], projects: Project[], activeId: string | null): Mention[] {
  const [files, setFiles] = useState<string[]>([]);
  const [answers, setAnswers] = useState(0);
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
    };
    void invoke<string[]>("mention_files", { folder, query, fresh }).then(show, () => show([]));
  }, [query, folder, answers]);
  if (query === undefined) return [];
  return [
    ...files.filter(path => has(path, query.replace(/^\.\//, ""))).slice(0, 12).map((path): Mention => ({ kind: "file", path })),
    ...chats.filter(c => c.id !== activeId && !c.archived && !c.peer && c.messages.length && has(c.title, query)).slice(0, 5)
      .map((chat): Mention => ({ kind: "chat", chat })),
    ...projects.filter(p => p.folder && has(p.name, query)).slice(0, 5).map((project): Mention => ({ kind: "project", project })),
  ];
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
