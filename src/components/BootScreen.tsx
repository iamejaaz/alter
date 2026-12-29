import { useLayoutEffect, useRef, useState } from "react";
import { groupMessages } from "../App";
import { composing } from "../lib/escape";
import { IS_MAC, openChatKey, storage, type Conversation } from "../lib/store";
import FoldedText from "./FoldedText";
import { IconArrowUp } from "./Icons";
import Markdown from "./Markdown";
import NavigationRail from "./NavigationRail";
import ToolSteps from "./ToolSteps";

const nothing = () => {};
const draftsKey = "alter.drafts";
const rows = [72, 58, 84, 46, 66, 78, 52, 62];

const loadDrafts = (): Record<string, string> => {
  try { return JSON.parse(localStorage.getItem(draftsKey) ?? "{}") ?? {}; } catch { return {}; }
};

function lastItems(chat: Conversation) {
  const items = groupMessages(chat.messages.slice(-80));
  let size = 0;
  let start = items.length;
  while (start > 0 && size < 9000) {
    const item = items[--start];
    size += item.kind === "msg" ? item.m.content.length : 400;
  }
  return items.slice(start);
}

export default function BootScreen({ chat }: { chat?: Conversation }) {
  const draftKey = chat?.id ?? openChatKey([]);
  const [text, setText] = useState(() => loadDrafts()[draftKey] ?? "");
  const [activity] = useState(() => storage.loadSettings().activity);
  const [waiting, setWaiting] = useState(false);
  const [items] = useState(() => chat ? lastItems(chat) : []);
  const scroll = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const hidden = localStorage.getItem("alter.sidebarHidden") === "1";
  const [toEnd] = useState(() => () => scroll.current?.scrollTo(0, scroll.current.scrollHeight));
  useLayoutEffect(() => {
    toEnd();
    box.current?.focus({ preventScroll: true });
  }, []);
  const write = (value: string) => {
    setText(value);
    try { localStorage.setItem(draftsKey, JSON.stringify({ ...loadDrafts(), [draftKey]: value })); } catch {}
  };
  return (
    <div className="alter-shell flex h-full bg-[var(--bg)] text-[var(--txt)]">
      <div className="contents" {...{ inert: "" }}>
        <NavigationRail active={null} hidden={hidden} waiting={0} toggle={nothing} create={nothing} switchChat={nothing} usage={nothing} commands={nothing} settings={nothing} />
        {!hidden && (
          <aside style={{ width: "var(--boot-list, 272px)" }} className="chat-list min-w-[220px] shrink-0 border-r border-[var(--bd-soft)] bg-[var(--sidebar)]">
            <div data-tauri-drag-region className={`h-[var(--header-height)] ${IS_MAC ? "pl-11" : "pl-2"}`} />
            <div className="space-y-3 px-4 pt-4 motion-safe:animate-pulse">
              {rows.map((width) => <div key={width} style={{ width: `${width}%` }} className="h-3 rounded bg-[var(--panel-2)]" />)}
            </div>
          </aside>
        )}
      </div>
      <main className="relative flex min-w-[360px] flex-[1_0_360px] flex-col">
        <header data-tauri-drag-region className={`flex h-[var(--header-height)] shrink-0 items-center border-b border-[var(--bd-soft)] pr-3 ${hidden ? "pl-10" : "pl-2"}`}>
          <span className="truncate px-2 text-[length:var(--type-ui)] font-medium">{chat?.title || "New chat"}</span>
        </header>
        <div ref={scroll} className="flex-1 overflow-y-auto overflow-x-hidden">
          <div className="chat-flow mx-auto">
            {items.map((item) => item.kind === "tools"
              ? <ToolSteps key={item.key} steps={item.steps} live={false} view={activity} start={item.start} end={item.end} />
              : item.kind === "msg" && item.m.content && (item.m.role === "user" ? (
                <div key={item.i} data-chat-message="user" className="flex justify-end pb-[1.375rem]">
                  <div className="chat-bubble max-w-[80%] whitespace-pre-wrap [overflow-wrap:anywhere]"><FoldedText text={item.m.content} /></div>
                </div>
              ) : (
                <div key={item.i} data-chat-message="assistant" className="pb-[1.625rem]"><Markdown text={item.m.content} onGrow={toEnd} /></div>
              )))}
          </div>
        </div>
        <div className="relative px-4 pt-1 pb-3">
          <div className="relative mx-auto max-w-3xl">
            <p role="status" className="mb-1 px-2 text-[0.8125rem] text-[var(--txt-dim)]">
              {waiting ? "Your chats are still loading. Your text is kept, so send it in a moment." : <span className="sr-only">Loading your chats</span>}
            </p>
            <div className="chat-composer relative rounded-[0.9375rem] border border-[var(--bd)] bg-[var(--composer)]">
              <textarea ref={box} rows={1} value={text} onChange={(e) => write(e.target.value)} aria-label="Message Alter" placeholder="Ask Alter anything…"
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.shiftKey || composing(e.nativeEvent)) return;
                  e.preventDefault();
                  setWaiting(true);
                }}
                className="relative block w-full resize-none bg-transparent composer-text focus:outline-none placeholder:text-[var(--txt-faint)]" />
              <div className="composer-controls flex h-10 items-center justify-end px-2 pb-1">
                <button disabled aria-label="Send message" className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--txt)] text-[var(--bg)] opacity-25"><IconArrowUp /></button>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
