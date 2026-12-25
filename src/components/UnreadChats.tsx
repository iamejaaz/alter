import { useState } from "react";
import { storage } from "../lib/store";

export default function UnreadChats() {
  const [closed, setClosed] = useState(false);
  const unread = [...storage.unreadChats()];
  if (closed || !unread.length) return null;
  const one = unread.length === 1;
  return (
    <div role="alert" className="fixed inset-x-4 top-10 z-[90] mx-auto max-w-xl rounded-xl border border-[var(--bd)] bg-[var(--modal)] p-3 text-[0.8125rem] text-[var(--txt)] shadow-lg">
      <strong>{one ? "1 chat could not be opened." : `${unread.length} chats could not be opened.`}</strong>{" "}
      {one ? "Its file is kept and not changed. Alter tries again at the next start." : "Their files are kept and not changed. Alter tries again at the next start."}
      <details className="mt-1 text-[var(--txt-dim)]">
        <summary className="cursor-pointer">Details</summary>
        <ul className="mt-1 max-h-40 overflow-y-auto break-words">{unread.map(([id, reason]) => <li key={id}>{reason}</li>)}</ul>
      </details>
      <button className="mt-2 rounded-lg border border-[var(--bd)] px-2.5 py-1 hover:bg-[var(--panel-2)]" onClick={() => setClosed(true)}>Close</button>
    </div>
  );
}
