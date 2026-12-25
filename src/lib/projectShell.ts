import { invoke } from "@tauri-apps/api/core";
import { IS_WINDOWS } from "./store";
import type { Terminal } from "@xterm/xterm";

export interface ProjectShell {
  cwd: string;
  root: HTMLDivElement;
  shown: boolean;
  message: string;
  ended: boolean;
  changed?: () => void;
  id?: string;
  terminal?: Terminal;
  run: (command: string) => void;
  close: () => void;
}

const shells = new Map<string, ProjectShell>();

export const projectShell = (chat: string) => shells.get(chat);

export function closeProjectShell(chat: string, keep?: string | null) {
  const shell = shells.get(chat);
  if (!shell || shell.cwd === keep) return;
  shells.delete(chat);
  shell.close();
}

export function moveProjectShell(from: string, to: string) {
  const shell = shells.get(from);
  if (!shell) return;
  shells.delete(from);
  shells.set(to, shell);
}

export async function projectShellBusy(chat: string) {
  const id = shells.get(chat)?.id;
  return !!id && await invoke<boolean>("terminal_busy", { id }).catch(() => false);
}

export function openProjectShell(chat: string, cwd: string): ProjectShell {
  closeProjectShell(chat);
  const root = document.createElement("div");
  root.className = "h-full";
  let closed = false;
  let id: string | undefined;
  let dispose: (() => void) | undefined;
  let timer: number | undefined;
  const setMessage = (message: string) => {
    shell.message = message;
    shell.changed?.();
  };
  let pending = "";
  let send = () => {};
  const stop = () => {
    closed = shell.ended = true;
    clearTimeout(timer);
    if (id) void invoke("terminal_close", { id }).catch(() => {});
    id = shell.id = undefined;
  };
  const close = () => {
    window.removeEventListener("pagehide", close);
    stop();
    dispose?.();
    dispose = undefined;
  };
  async function start() {
    const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
    if (closed) return;
    const color = (key: string) => getComputedStyle(document.documentElement).getPropertyValue(key).trim();
    const theme = () => ({
      background: color("--code-bg"), foreground: color("--code-txt"), cursor: color("--txt"), cursorAccent: color("--code-bg"),
      selectionBackground: color("--txt") + "33",
    });
    const terminal = new Terminal({ cursorBlink: true, fontSize: 13, scrollback: 3000, minimumContrastRatio: 4.5, theme: theme() });
    shell.terminal = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(root);
    fit.fit();
    let wake = () => {};
    const observer = new ResizeObserver(() => { if (root.clientWidth) { fit.fit(); wake(); } });
    observer.observe(root);
    const themed = new MutationObserver(() => { terminal.options.theme = theme(); });
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    dispose = () => { themed.disconnect(); observer.disconnect(); terminal.dispose(); };
    id = await invoke<string>("terminal_start", { cwd, cols: terminal.cols, rows: terminal.rows });
    if (closed) return close();
    shell.id = id;
    let resize: [number,number] | undefined = [terminal.cols,terminal.rows];
    let busy = false;
    const poll = async () => {
      if (closed || busy) return;
      busy = true;
      clearTimeout(timer);
      const request = { id, input: pending || undefined, resize };
      pending = "";
      resize = undefined;
      try {
        const bytes = await invoke<number[] | null>("terminal_io", request);
        if (closed) return;
        if (bytes === null) {
          stop();
          setMessage("Shell exited.");
          terminal.options.disableStdin = true;
          return;
        }
        if (bytes.length) await new Promise<void>(resolve => terminal.write(Uint8Array.from(bytes), resolve));
        if (!closed) timer = window.setTimeout(poll, pending || resize || bytes.length ? 0 : document.hidden || !root.clientWidth ? 1000 : 50);
      } catch (e) {
        const failed = !closed;
        close();
        if (failed) setMessage(String(e));
      } finally {
        busy = false;
      }
    };
    terminal.onResize(({cols,rows}) => { resize = [cols,rows]; void poll(); });
    terminal.onKey(({ key, domEvent }) => {
      if (closed || !domEvent.isTrusted || !root.contains(document.activeElement)) return;
      if (shell.message) setMessage("");
      pending += key;
      void poll();
    });
    const reply = (text: string) => {
      if (!closed && pending.length < 4096) pending += text;
      return true;
    };
    terminal.parser.registerCsiHandler({ final: "n" }, ([query]) => {
      const { cursorX, cursorY } = terminal.buffer.active;
      if (query === 6) return reply(`\x1b[${cursorY + 1};${Math.min(cursorX + 1, terminal.cols)}R`);
      return query === 5 ? reply("\x1b[0n") : true;
    });
    terminal.parser.registerCsiHandler({ final: "c" }, ([query]) => query ? true : reply("\x1b[?1;2c"));
    const paste = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const text = (event.clipboardData?.getData("text/plain") ?? "").replace(/[\r\n]+$/, "");
      if (closed || !event.isTrusted || !root.contains(document.activeElement)) return;
      if (/[\x00-\x1f\x7f]/.test(text) || text.length > 8192) {
        setMessage("Paste one line at a time, up to 8,192 characters.");
        return;
      }
      if (shell.message) setMessage("");
      pending += text;
      void poll();
    };
    root.addEventListener("paste", paste, true);
    const shown = () => { if (!document.hidden) void poll(); };
    wake = shown;
    document.addEventListener("visibilitychange", shown);
    dispose = () => { document.removeEventListener("visibilitychange", shown); root.removeEventListener("paste", paste, true); themed.disconnect(); observer.disconnect(); terminal.dispose(); };
    if (root.clientWidth) terminal.focus();
    send = () => void poll();
    void poll();
  }
  const shell: ProjectShell = { cwd, root, shown: true, message: "", ended: false, run: command => { pending += (IS_WINDOWS ? "" : "\x05\x15") + command + "\r"; send(); }, close };
  shells.set(chat, shell);
  window.addEventListener("pagehide", close);
  void start().catch(e => {
    const failed = !closed;
    close();
    if (failed) setMessage(String(e));
  });
  return shell;
}

export function runInProjectShell(chat: string, cwd: string, command: string) {
  const old = shells.get(chat);
  const shell = old && !old.ended && old.cwd === cwd ? old : openProjectShell(chat, cwd);
  shell.shown = true;
  shell.run(command);
  return shell;
}
