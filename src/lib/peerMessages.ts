import { invoke } from "@tauri-apps/api/core";
import { attachedText } from "./api";
import { storedAttachment, type Attachment, type Conversation, type Message } from "./store";

export interface PeerEvent {
  fromPid: number | null;
  fromName: string;
  routeId?: string;
  msgId: string;
  content: string;
  attachments?: Attachment[];
}

export function appendPeer(messages: Message[], message: Message, streaming: boolean) {
  const tail = messages[messages.length - 1];
  if (streaming && tail?.role === "assistant" && !tail.peer && !tail.sentTo)
    return [...messages.slice(0, -1), message, tail];
  return [...messages, message];
}

export function receivePeer(
  chats: Conversation[], event: PeerEvent, id: string, focused: string | null, streaming: Set<string>
): Conversation[] {
  const { fromPid, routeId, fromName, msgId, content, attachments } = event;
  const matches = fromPid ? chats.filter((c) => c.peer?.pid === fromPid && c.peer.routeId === routeId) : [];
  if (msgId && matches.some((c) => c.messages.some((m) => m.peer?.dir === "in" && m.peer.msgId === msgId))) return chats;
  const hit = matches.sort((a, b) => (b.peer!.sentAt ?? 0) - (a.peer!.sentAt ?? 0))[0];
  const msg: Message = { role: "assistant", createdAt: Date.now(), content, attachments, peer: { pid: fromPid ?? 0, routeId, name: fromName, dir: "in", msgId: msgId || id } };
  if (!hit) return [{ id, title: fromName, unread: true, messages: [msg], createdAt: Date.now(), peer: { pid: fromPid ?? 0, routeId, name: fromName } }, ...chats];
  return chats.map((c) => c.id !== hit.id ? c : {
    ...c, unread: c.id !== focused, peer: { ...c.peer!, name: fromName },
    messages: appendPeer(c.messages, msg, streaming.has(c.id)),
  });
}

export const storePicture = (chats: Conversation[], id: string): Conversation[] => chats.map((c) =>
  !c.messages.some((m) => m.attachments?.some((a) => a.id === id)) ? c : {
    ...c, messages: c.messages.map((m) => m.attachments?.some((a) => a.id === id)
      ? { ...m, attachments: m.attachments.map((a) => a.id === id ? storedAttachment({ ...a, stored: true }) : a) } : m),
  });

export const withFileNames = (m: Message) => m.content + (m.attachments ?? []).map((a) => `\n\n[Attached: ${a.name}. Only the name is given here.]`).join("");

export function peerStatus(c: Conversation, id: string, status: string, pendingOnly = false, fromPid?: number | null, routeId?: string): Conversation {
  if (!id || !status) return c;
  const at = c.messages.findIndex((m) => (m.peer?.dir === "out" && m.peer.msgId === id) || m.sentTo?.msgId === id);
  if (at < 0) return c;
  const messages = c.messages.slice();
  const m = messages[at];
  const tag = m.sentTo ?? m.peer!;
  if (fromPid !== undefined && (!fromPid || routeId !== tag.routeId || fromPid !== (tag.pid ?? c.peer?.pid))) return c;
  if ((pendingOnly && tag.status !== "sending") || (tag.status === "read" && status === "delivered")) return c;
  messages[at] = m.sentTo ? { ...m, sentTo: { ...m.sentTo, status } } : { ...m, peer: { ...m.peer!, status } };
  return { ...c, messages };
}

export async function deliverPeer(
  update: (fn: (c: Conversation) => Conversation) => void,
  peer: { pid: number; routeId?: string; name: string }, title: string, msgId: string, text: string,
  attachments: Attachment[], streaming: boolean, source?: Message
) {
  const tag = { pid: peer.pid, routeId: peer.routeId, name: peer.name, status: "sending", msgId };
  update((c) => ({
    ...c,
    peer: c.peer?.pid === peer.pid && c.peer.routeId === peer.routeId ? { ...c.peer, sentAt: Date.now() } : c.peer,
    messages: source
      ? c.messages.map((m) => m === source ? { ...m, sentTo: tag } : m)
      : appendPeer(c.messages, { role: "user", createdAt: Date.now(), content: text, attachments: attachments.length ? attachments.map(storedAttachment) : undefined, peer: { ...tag, dir: "out" } }, streaming),
  }));
  try {
    if (!peer.pid) throw new Error("Choose a running session with @ before replying.");
    const files = await Promise.all(attachments.map(async (a) => {
      if (a.kind === "file") return { name: a.name + ".txt", text: attachedText([a]).trim() };
      if (a.kind === "text") return { name: a.comment !== undefined ? a.name.replace(/[/:]/g, " ") + ".txt" : /\.pdf$/i.test(a.name) ? a.name + ".txt" : a.name, text: (a.excerpt ? `[${a.excerpt}]\n` : "") + (a.text ?? "") };
      const dataUrl = a.dataUrl || (a.stored && await invoke<string>("load_attachment", { id: a.id }));
      if (!dataUrl) throw new Error("Couldn’t load " + a.name + ". Attach it again.");
      return { name: a.name, dataUrl };
    }));
    await invoke("peer_send", { pid: peer.pid, routeId: peer.routeId, text, fromName: "Alter · " + title, files, msgId });
    update((c) => peerStatus(c, msgId, "sent", true));
    return true;
  } catch (e) {
    update((c) => peerStatus(c, msgId, "failed · " + (e instanceof Error ? e.message : String(e)), true));
    return false;
  }
}

export function lastPeerInput(c: Conversation) {
  const last = [...c.messages].reverse().find((m) => m.peer || m.sentTo);
  return last?.peer?.dir === "in" && last.peer.pid === c.peer?.pid && last.peer.routeId === c.peer?.routeId ? last : undefined;
}
