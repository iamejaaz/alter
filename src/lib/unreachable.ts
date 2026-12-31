import { isLoopbackEndpoint, PROVIDER_PRESETS } from "./store";

export function serverOrigin(value: string) {
  try { return new URL(value).origin; } catch { return ""; }
}

export const claudeLost = (raw: string) =>
  /^API Error: .*(?:\((?:ECONNREFUSED|ConnectionRefused|ENOTFOUND|EAI_AGAIN|FailedToOpenSocket|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EHOSTDOWN)\)|Check your internet connection)/.test(raw);

export const isUnreachable = (raw: string) => /error sending request/i.test(raw);

export function unreachable(baseUrl: string, check = "your internet connection") {
  let host = "";
  try { host = new URL(baseUrl).host; } catch {}
  if (!isLoopbackEndpoint(baseUrl)) return `Alter couldn't reach ${host || "the server"}. Check ${check}.`;
  const app = ["Ollama", "LM Studio"].find((name) => serverOrigin(PROVIDER_PRESETS[name].baseUrl) === serverOrigin(baseUrl));
  return `Nothing is running at ${host}. Start ${app ?? "your local server"}, then try again.`;
}

export function providerSentence(raw: string): string | undefined {
  const page = raw.match(/^\s*HTTP (\d{3})\s*—\s*(?:<[\s\S]*)?$/)?.[1];
  if (page === "413") return "This message is too large for the server (HTTP 413). Remove an attachment or start a new chat.";
  if (page) return page < "500" ? `The server refused the request (HTTP ${page}). Check the Base URL in Settings, and your network or VPN.`
    : `The server could not answer the request (HTTP ${page}). Try again later.`;
  const [, http, api, body] = raw.match(/^\s*(?:HTTP (\d{3})\s*—|(?:[^{[]* )?API Error: (\d{3}))?\s*([{[][\s\S]*)$/) ?? [];
  try {
    const data = JSON.parse(body);
    const first = Array.isArray(data) ? data[0] : data;
    const cause = first?.error?.metadata?.raw;
    const inner = typeof cause === "string" && (providerSentence(cause) ?? (/^\s*[{[<]/.test(cause) ? "" : cause.trim()));
    const text = inner || (first?.error?.message ?? first?.message ?? first?.detail ?? first?.error);
    if (typeof text === "string" && text.trim()) return text.trim() + (http ?? api ? ` (HTTP ${http ?? api})` : "");
  } catch {}
}
