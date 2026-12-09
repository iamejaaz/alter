import { textSize } from "./lib/textSize";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { bootChats } from "./lib/store";

document.documentElement.style.fontSize = textSize() + "px";
const savedTheme = localStorage.getItem("alter.theme");
if (savedTheme === "light") document.documentElement.dataset.theme = "light";

const root = ReactDOM.createRoot(document.getElementById("root")!);
async function start() {
  try {
    await bootChats();
    root.render(<React.StrictMode><App /></React.StrictMode>);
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
