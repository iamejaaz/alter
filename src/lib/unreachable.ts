import { isLoopbackEndpoint, PROVIDER_PRESETS } from "./store";

export function serverOrigin(value: string) {
  try { return new URL(value).origin; } catch { return ""; }
}

export const isUnreachable = (raw: string) => /error sending request/i.test(raw);

export function unreachable(baseUrl: string, check = "your internet connection") {
  let host = "";
  try { host = new URL(baseUrl).host; } catch {}
  if (!isLoopbackEndpoint(baseUrl)) return `Alter couldn't reach ${host || "the server"}. Check ${check}.`;
  const app = ["Ollama", "LM Studio"].find((name) => serverOrigin(PROVIDER_PRESETS[name].baseUrl) === serverOrigin(baseUrl));
  return `Nothing is running at ${host}. Start ${app ?? "your local server"}, then try again.`;
}
