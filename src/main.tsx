import { textSize } from "./lib/textSize";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import BootScreen from "./components/BootScreen";
import UnreadChats from "./components/UnreadChats";
import "./index.css";
import { bootChats } from "./lib/store";

document.documentElement.style.fontSize = textSize() + "px";

class Guard extends React.Component<{ children: React.ReactNode; quiet?: boolean }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  render() {
    if (!this.state.broken) return this.props.children;
    if (this.props.quiet) return null;
    return (
      <main className="mx-auto max-w-xl p-10 text-[var(--txt)]">
        <h1 className="mb-3 text-lg font-medium">Something went wrong on this screen</h1>
        <p className="mb-4 text-sm text-[var(--txt-dim)]">Your chats are saved. Reload to continue.</p>
        <button onClick={() => location.reload()} className="rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-1.5 text-sm hover:bg-[var(--panel-2)]">Reload Alter</button>
      </main>
    );
  }
}

const root = ReactDOM.createRoot(document.getElementById("root")!);
async function start() {
  try {
    await bootChats((chat) => root.render(<Guard quiet><BootScreen chat={chat} /></Guard>));
    root.render(<React.StrictMode><Guard><App /><UnreadChats /></Guard></React.StrictMode>);
  } catch (error) {
    root.render(
      <main className="mx-auto max-w-xl p-10 text-[var(--txt)]">
        <h1 className="mb-3 text-lg font-medium">Alter couldn’t open your chats</h1>
        <p>Saving is paused to protect your history. Check access to the chat files and try again.</p>
        <p className="my-4 break-words text-sm text-[var(--txt-dim)]">{String(error)}</p>
        <button className="rounded-lg border border-[var(--bd)] px-3 py-2" onClick={() => void start()}>Try again</button>
      </main>
    );
  }
}
void start();
