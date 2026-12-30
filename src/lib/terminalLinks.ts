import { invoke } from "@tauri-apps/api/core";
import type { ILink, Terminal } from "@xterm/xterm";
import { IS_MAC } from "./store";

export function terminalLinks(root: HTMLElement) {
  return {
    activate: (event: MouseEvent, url: string) => { if (IS_MAC ? event.metaKey : event.ctrlKey) void invoke("open_external", { url }).catch(() => {}); },
    hover: (_: MouseEvent, url: string) => { root.title = `${url}\n${IS_MAC ? "Cmd" : "Ctrl"} click to open`; },
    leave: () => { root.title = ""; },
  };
}

export function linkAddresses(terminal: Terminal, link: ReturnType<typeof terminalLinks>) {
  terminal.registerLinkProvider({
    provideLinks(row, found) {
      const buffer = terminal.buffer.active;
      let first = row - 1;
      while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
      let text = "";
      const cells: { x: number; y: number }[] = [];
      for (let y = first; y === first || buffer.getLine(y)?.isWrapped; y++) {
        const line = buffer.getLine(y);
        for (let x = 0; line && x < line.length; x++) {
          const cell = line.getCell(x);
          if (!cell?.getWidth()) continue;
          const chars = cell.getChars() || " ";
          text += chars;
          for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, y: y + 1 });
        }
      }
      const links: ILink[] = [];
      for (const match of text.matchAll(/https?:\/\/[^\s"'<>`()[\]{}]*[^\s"'<>`()[\]{}.,;:!?]/g)) {
        const range = { start: cells[match.index], end: cells[match.index + match[0].length - 1] };
        if (range.start.y <= row && range.end.y >= row)
          links.push({ range, text: match[0], ...link });
      }
      found(links.length ? links : undefined);
    },
  });
}
