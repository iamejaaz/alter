import { invoke } from "@tauri-apps/api/core";
import { IS_MAC, IS_WINDOWS } from "./store";
import type { Terminal } from "@xterm/xterm";
import { confirmDialog } from "./confirm";
import { subscribeSize, textSize } from "./textSize";
import { linkAddresses, terminalLinks } from "./terminalLinks";
import { nextChunk, PASTE_LIMIT, pasteLines, pasteText } from "./terminalPaste";

export interface ProjectShell {
  number: number;
  cwd: string;
  root: HTMLDivElement;
  shown: boolean;
  message: string;
  ended: boolean;
  ranAt?: number;
  changed?: () => void;
  id?: string;
  terminal?: Terminal;
  run: (command: string) => void;
  close: () => void;
}

const shells = new Map<string, ProjectShell[]>();

export const projectShells = (chat: string) => shells.get(chat) ?? [];

function setShells(chat: string, list: ProjectShell[]) {
  if (list.length) shells.set(chat, list);
  else shells.delete(chat);
}

export function closeProjectShell(chat: string, shell: ProjectShell) {
  setShells(chat, projectShells(chat).filter(s => s !== shell));
  shell.close();
}

export function closeProjectShells(chat: string, keep?: string | null) {
  for (const shell of projectShells(chat)) if (shell.cwd !== keep) closeProjectShell(chat, shell);
}

const listServers = (chat: string, id?: string) => {
  if (id && !chat.startsWith("new:")) void invoke("terminal_chat", { id, chat }).catch(() => {});
};

export function moveProjectShells(from: string, to: string) {
  const open = projectShells(from);
  if (!open.length) return;
  shells.delete(from);
  shells.set(to, open);
  for (const shell of open) listServers(to, shell.id);
}

export function showProjectShell(chat: string, shown?: ProjectShell) {
  for (const shell of projectShells(chat)) shell.shown = shell === shown;
}

export async function busyProjectShells(open: ProjectShell[]) {
  const busy = await Promise.all(open.map(({ id }) => !!id && invoke<boolean>("terminal_busy", { id }).catch(() => false)));
  return busy.filter(Boolean).length;
}

export function openProjectShell(chat: string, cwd: string, old?: ProjectShell): ProjectShell {
  const root = document.createElement("div");
  root.className = "h-full";
  let closed = false;
  let id: string | undefined;
  let dispose: (() => void) | undefined;
  let timer: number | undefined;
  let quiet = 0;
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
    const fontSize = () => Math.round(textSize() * 13 / 16);
    const linkHandler = terminalLinks(root);
    const terminal = new Terminal({ linkHandler, cursorBlink: true, fontSize: fontSize(), scrollback: 3000, minimumContrastRatio: 4.5, theme: theme() });
    shell.terminal = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    linkAddresses(terminal, linkHandler);
    terminal.open(root);
    fit.fit();
    let wake = () => {};
    const observer = new ResizeObserver(() => { if (root.clientWidth) { fit.fit(); wake(); } });
    observer.observe(root);
    const themed = new MutationObserver(() => { terminal.options.theme = theme(); });
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const unsize = subscribeSize(() => {
      terminal.options.fontSize = fontSize();
      if (root.clientWidth) fit.fit();
    });
    dispose = () => { unsize(); themed.disconnect(); observer.disconnect(); terminal.dispose(); };
    id = await invoke<string>("terminal_start", { cwd, cols: terminal.cols, rows: terminal.rows });
    if (closed) return close();
    shell.id = id;
    for (const [key, open] of shells) if (open.includes(shell)) listServers(key, id);
    let resize: [number,number] | undefined = [terminal.cols,terminal.rows];
    let busy = false;
    const poll = async () => {
      if (closed || busy) return;
      busy = true;
      clearTimeout(timer);
      const [input, rest] = nextChunk(pending);
      const request = { id, input: input || undefined, resize };
      pending = rest;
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
        quiet = bytes.length ? 0 : quiet + 1;
        if (!closed) timer = window.setTimeout(poll, pending || resize || bytes.length ? 0 : document.hidden || !root.clientWidth ? 500 * 2 ** Math.min(quiet, 4) : quiet < 20 ? 50 : 250);
      } catch (e) {
        const failed = !closed;
        close();
        if (failed) setMessage(String(e));
      } finally {
        busy = false;
      }
    };
    const pollNow = () => {
      quiet = 0;
      void poll();
    };
    terminal.attachCustomKeyEventHandler(event => {
      const windowsCopy = IS_WINDOWS && !event.shiftKey && terminal.hasSelection();
      if (IS_MAC || event.type !== "keydown" || event.code !== "KeyC" || !event.ctrlKey || event.altKey || event.metaKey || !(event.shiftKey || windowsCopy)) return true;
      event.preventDefault();
      if (terminal.hasSelection()) void navigator.clipboard.writeText(terminal.getSelection()).catch(() => {});
      if (windowsCopy) terminal.clearSelection();
      return false;
    });
    terminal.onResize(({cols,rows}) => { resize = [cols,rows]; pollNow(); });
    for (const name of ["keydown", "keypress", "input", "mousedown", "wheel"])
      root.addEventListener(name, event => { if (!event.isTrusted) event.stopImmediatePropagation(); }, true);
    const { coreService } = (terminal as unknown as { _core: { coreService: { onUserInput: (fired: () => void) => void } } })._core;
    let byUser = false;
    coreService.onUserInput(() => { byUser = true; });
    const type = (text: string) => {
      if (closed) return;
      if (shell.message) setMessage("");
      pending += text;
      pollNow();
    };
    terminal.onData(text => {
      if (byUser) type(text);
      byUser = false;
    });
    terminal.onBinary(text => { if (!/[^\x00-\x7f]/.test(text)) type(text); });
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
    const paste = async (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const text = pasteText(event.clipboardData?.getData("text/plain") ?? "");
      if (closed || !text || !event.isTrusted || !root.contains(document.activeElement)) return;
      if (text.length > PASTE_LIMIT) {
        setMessage("This text is too long to paste. Paste up to 500,000 characters at a time.");
        return;
      }
      const lines = pasteLines(text);
      if (lines > 1 && !terminal.modes.bracketedPasteMode) {
        const go = await confirmDialog(`Paste ${lines} lines? Each line runs as soon as it is pasted.`, { confirmLabel: "Paste" });
        if (closed || !go) return;
      }
      if (shell.message) setMessage("");
      pending += terminal.modes.bracketedPasteMode ? `\x1b[200~${text}\x1b[201~` : text;
      pollNow();
    };
    root.addEventListener("paste", paste, true);
    const shown = () => { if (!document.hidden) pollNow(); };
    wake = shown;
    document.addEventListener("visibilitychange", shown);
    dispose = () => { document.removeEventListener("visibilitychange", shown); root.removeEventListener("paste", paste, true); unsize(); themed.disconnect(); observer.disconnect(); terminal.dispose(); };
    if (root.clientWidth) terminal.focus();
    send = pollNow;
    void poll();
  }
  const open = projectShells(chat);
  let number = old?.number ?? 1;
  while (!old && open.some(s => s.number === number)) number++;
  const shell: ProjectShell = { number, cwd, root, shown: true, message: "", ended: false, close,
    run: command => { shell.ranAt = Date.now(); pending += (IS_WINDOWS ? "" : "\x05\x15") + command + "\r"; send(); } };
  shells.set(chat, old ? open.map(s => s === old ? shell : s) : [...open, shell]);
  old?.close();
  window.addEventListener("pagehide", close);
  void start().catch(e => {
    const failed = !closed;
    close();
    if (failed) setMessage(String(e));
  });
  return shell;
}

export async function runInProjectShell(chat: string, cwd: string, command: string) {
  const open = projectShells(chat).filter(s => !s.ended && s.cwd === cwd).sort((a, b) => Number(b.shown) - Number(a.shown));
  let idle: ProjectShell | undefined;
  const starting = (item: ProjectShell) => !!item.ranAt && (!item.id || Date.now() - item.ranAt < 1000);
  for (const item of open) if (!idle && !starting(item) && !await busyProjectShells([item])) idle = item;
  const shell = idle ?? openProjectShell(chat, cwd);
  showProjectShell(chat, shell);
  shell.run(command);
  return shell;
}
