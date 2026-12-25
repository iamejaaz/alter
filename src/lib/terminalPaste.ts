export const PASTE_LIMIT = 500_000;
const CHUNK = 16_000;

export const pasteText = (raw: string) => raw
  .replace(/\r\n?|\n/g, "\r")
  .replace(/[\x00-\x08\x0a-\x0c\x0e-\x1f\x7f-\x9f]/g, "")
  .replace(/\r+$/, "");

export const pasteLines = (text: string) => text.split("\r").length;

export function nextChunk(pending: string): [string, string] {
  let cut = Math.min(CHUNK, pending.length);
  if (cut < pending.length && /[\ud800-\udbff]/.test(pending[cut - 1])) cut--;
  return [pending.slice(0, cut), pending.slice(cut)];
}
