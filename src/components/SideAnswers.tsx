import type { Conversation } from "../lib/store";
import { CopyIconButton } from "./CopyButton";
import { IconClose } from "./Icons";
import LiveAnswer from "./LiveAnswer";

const action = "rounded-md px-2 py-1 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]";

export default function SideAnswers({ chats, running, step, onOpen, onAdd, onClose, onStop, onRetry }: {
  chats: Conversation[];
  running: string[];
  step: (id: string) => string | undefined;
  onOpen: (id: string) => void;
  onAdd: (text: string) => void;
  onClose: (id: string) => void;
  onStop: (id: string) => void;
  onRetry: (chat: Conversation, index: number) => void;
}) {
  return (
    <div className="mb-2 flex max-h-[45vh] flex-col gap-2 overflow-y-auto overscroll-contain [&>*]:shrink-0">
      {chats.map(chat => {
        const live = running.includes(chat.id);
        const at = chat.messages.map(m => m.role === "user" && !m.hidden).lastIndexOf(true);
        const question = chat.messages[at];
        const said = chat.messages.slice(at + 1).filter(m => m.role === "assistant" && m.content);
        const answer = said[said.length - 1]?.content ?? "";
        const problem = !live && (question?.failed || (!answer && "No answer."));
        return (
          <section key={chat.id} aria-label="Side question" className="group rounded-lg border border-[var(--bd-soft)] bg-[var(--panel)] px-3 py-2">
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1 truncate text-[0.8125rem] text-[var(--txt-dim)]" title={question?.content}>{question?.content}</p>
              <button type="button" aria-label="Close side question" title="Close. The answer stays in Archived."
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] [&>svg]:h-3.5 [&>svg]:w-3.5"
                onClick={() => onClose(chat.id)}><IconClose /></button>
            </div>
            {answer && <div className="mt-1 max-h-[28vh] overflow-y-auto overscroll-contain text-sm"><LiveAnswer id={chat.id} text={answer} saved={answer} live={live} /></div>}
            {live && !answer && <p className="mt-1 text-sm text-[var(--txt-dim)]">{step(chat.id) ?? "Thinking"}</p>}
            {problem && <p className="mt-1 text-sm text-[var(--txt-dim)]">{problem}</p>}
            <div className="-ml-2 mt-1 flex items-center gap-1">
              {live ? <button type="button" className={action} onClick={() => onStop(chat.id)}>Stop</button>
                : problem ? <button type="button" className={action} onClick={() => onRetry(chat, at)}>Try again</button>
                : <button type="button" className={action} title="Put the answer in the message box as a quote" onClick={() => onAdd(answer)}>Add to chat</button>}
              <button type="button" className={action} title="Open it as its own chat to ask more" onClick={() => onOpen(chat.id)}>Open</button>
              {answer && !live && <CopyIconButton text={answer} label="Copy answer" />}
            </div>
          </section>
        );
      })}
    </div>
  );
}
