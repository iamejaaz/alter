import { useLayoutEffect, useRef } from "react";
import { attachedText, localTurnContext, sinceSummary, type UsageReading } from "../lib/api";
import { localSession } from "../lib/forkChat";
import { connectionLabel, isCodexUrl, isLocalAgentUrl, profileOf, type Attachment, type Connection, type Conversation, type Message } from "../lib/store";
import { ProviderLimits } from "./UsageDialog";

export { attachedText };

const filesOf = (messages: Message[]) => messages.flatMap(m => m.role === "user" && !m.hidden && !m.peer && !m.peerPrompt && !m.sentTo ? m.attachments ?? [] : []);

export function earlierFiles(history: Message[], api: boolean) {
  const sent = api ? filesOf(sinceSummary(history).rest).filter(a => a.kind !== "image") : [];
  return { sent, left: filesOf(history).filter(a => !sent.includes(a)) };
}

const names = (files: Attachment[]) => [...new Set(files.map(f => f.name))].join(", ");

export default function ProviderSwitch({ target, chat, history, text, files, reading, retry, scheduled, cancel, confirm }: {
  target: Connection;
  chat: Conversation;
  history: Message[];
  text: string;
  files: Attachment[];
  reading?: UsageReading;
  retry: boolean;
  scheduled: boolean;
  cancel: () => void;
  confirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    main.current?.focus();
  }, []);
  const api = !isLocalAgentUrl(target.baseUrl);
  const codex = isCodexUrl(target.baseUrl);
  const session = localSession(chat, codex, profileOf(target));
  const earlier = localTurnContext(history, codex ? "codex" : "claude", session,
    target.model, text + attachedText(files), files.filter(f => f.kind === "image").length);
  const { sent, left } = earlierFiles(history, api);
  const texts = sent.filter(a => a.kind !== "file");
  const paths = sent.filter(a => a.kind === "file");
  return (
    <dialog ref={dialog} aria-labelledby="switch-title" onClose={cancel} onKeyDown={event => event.stopPropagation()}
      className="m-auto max-h-[88vh] w-[30rem] max-w-[92vw] overflow-y-auto rounded-2xl border border-[var(--bd)] bg-[var(--modal)] p-5 text-sm text-[var(--txt)] shadow-2xl backdrop:bg-black/50">
      <h2 id="switch-title" className="break-words text-base font-semibold">Switch to {connectionLabel(target)}?</h2>
      <p className="mt-2">{api ? "This chat’s earlier messages are sent to this API with your next message." : session ? "Resume the existing session." : "Start a fresh session."}</p>
      <p className="mt-1 text-[var(--txt-dim)]">{retry ? "Switching resends the request." : "The next message uses this connection. Editing the draft or receiving more replies can change the excerpt."}</p>
      {api ? null : earlier ? <details className="mt-3 rounded-lg bg-[var(--panel)] p-3">
        <summary className="cursor-pointer font-medium">Review chat text to include</summary>
        <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words font-sans text-[length:var(--type-meta)]">{earlier}</pre>
      </details> : <p className="mt-3">No additional chat history will be sent.</p>}
      <p className="mt-3 break-words">Files to send · {files.map(f => f.name).join(", ") || "None"}</p>
      {!!texts.length && <p className="mt-1 break-words">Earlier files sent with the chat · {names(texts)}</p>}
      {!!paths.length && <p className="mt-1 break-words text-[var(--txt-dim)]">Only the path is sent · {names(paths)}</p>}
      {!!left.length && <p className="mt-1 break-words text-[var(--txt-dim)]">{api ? "These are" : "Earlier files are"} not resent automatically. Reattach as needed · {names(left)}</p>}
      {target.apiKey ? <p className="mt-3">Account limits unavailable for API keys.</p>
        : <ProviderLimits name="Account limits" reading={reading} />}
      {scheduled && <p className="mt-3">Switching cancels this chat’s automatic retry.</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button onClick={cancel} className="rounded-lg px-3 py-2 hover:bg-[var(--panel)]">Cancel</button>
        <button ref={main} onClick={confirm} className="rounded-lg bg-indigo-600 px-3 py-2 font-medium text-white hover:bg-indigo-500">{retry ? "Switch and retry" : "Switch connection"}</button>
      </div>
    </dialog>
  );
}
