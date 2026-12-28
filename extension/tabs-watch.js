const KEPT_EVENTS = 500;
const recorded = new Map();
const HIDDEN = "[hidden]";
const LONG_NAME = "[\\w.\\-]{0,40}(?:token|secret|passw(?:or)?d|api[_-]?key|signature|credential|authorization|session|cookie|jwt|otp|csrf)[\\w.\\-]{0,40}";
const SECRET_NAME = `${LONG_NAME}|auth|sig|sid|key|code|pwd|pass`;
const SECRET_HEADER = new RegExp(`^(?:set-cookie2?|cookie|proxy-authorization|x-[\\w-]*(?:key|auth)|${SECRET_NAME})$`, "i");
const SECRET_WORD = new RegExp(`(\\b${LONG_NAME}=)[^&#;\\s"']+`, "gi");
const SECRET_QUERY = new RegExp(`([?&#;](?:${SECRET_NAME})=)[^&#;\\s"']+`, "gi");
const SECRET_FORM = new RegExp(`(^|&)((?:${SECRET_NAME})=)[^&\\s]+`, "gi");
const SECRET_JSON = new RegExp(`("(?:${SECRET_NAME})"\\s*:\\s*)("(?:[^"\\\\]|\\\\.)*"|[\\w.+-]+)`, "gi");
const SECRET_BEARER = /\b(Bearer|Basic|token)\s+[\w.~+/=-]{8,}/gi;
const USER_IN_URL = /(\bhttps?:\/\/)[^/\s@"']+@/gi;

const redact = (text) => String(text ?? "")
  .replace(USER_IN_URL, `$1${HIDDEN}@`)
  .replace(SECRET_QUERY, `$1${HIDDEN}`)
  .replace(SECRET_WORD, `$1${HIDDEN}`)
  .replace(SECRET_JSON, `$1"${HIDDEN}"`)
  .replace(SECRET_BEARER, `$1 ${HIDDEN}`);

function startRecording(tabId) {
  recorded.set(tabId, { since: Date.now(), site: null, requests: new Map(), messages: [], console: false });
}

const argText = (a) => a.value !== undefined ? (typeof a.value === "string" ? a.value : JSON.stringify(a.value)) : a.unserializableValue || a.description || a.type;

function keepMessage(log, level, text, at, url) {
  log.messages.push({ level, text: String(text).slice(0, 2000), at, site: siteOf(url) || log.site });
  if (log.messages.length > KEPT_EVENTS) log.messages.shift();
}

function recordEvent(src, method, p) {
  const log = recorded.get(src.tabId);
  if (!log || src.sessionId) return;
  if (method === "Page.frameNavigated" && !p.frame.parentId) log.site = siteOf(p.frame.url);
  else if (method === "Runtime.consoleAPICalled") keepMessage(log, p.type === "warning" ? "warn" : p.type, p.args.map(argText).join(" "), p.timestamp, p.stackTrace?.callFrames[0]?.url);
  else if (method === "Runtime.exceptionThrown") keepMessage(log, "error", p.exceptionDetails.exception?.description || p.exceptionDetails.text, p.timestamp, p.exceptionDetails.url);
  else if (method === "Log.entryAdded") keepMessage(log, p.entry.level === "warning" ? "warn" : p.entry.level, `${p.entry.text}${p.entry.url ? ` (${p.entry.url})` : ""}`, p.entry.timestamp);
  else if (method === "Network.requestWillBeSent") {
    log.requests.set(p.requestId, { id: p.requestId, method: p.request.method, url: p.request.url, type: p.type || "Other", start: p.timestamp, site: siteOf(p.documentURL) || log.site, sent: p.request.headers, body: p.request.postData, status: "pending" });
    if (log.requests.size > KEPT_EVENTS) log.requests.delete(log.requests.keys().next().value);
  } else if (method.startsWith("Network.")) {
    const r = log.requests.get(p.requestId);
    if (!r) return;
    if (method === "Network.responseReceived") Object.assign(r, { status: p.response.status, mime: p.response.mimeType, got: p.response.headers, type: p.type || r.type });
    if (method === "Network.loadingFinished") Object.assign(r, { ms: Math.round((p.timestamp - r.start) * 1000), size: p.encodedDataLength, done: true });
    if (method === "Network.loadingFailed") Object.assign(r, { ms: Math.round((p.timestamp - r.start) * 1000), status: r.status === "pending" ? p.canceled ? "cancelled" : "failed" : r.status, why: p.errorText, failed: !p.canceled });
  }
}

function matcher(pattern) {
  if (!pattern) return () => true;
  try {
    const re = new RegExp(pattern, "i");
    return (text) => re.test(text);
  } catch {
    const plain = String(pattern).toLowerCase();
    return (text) => text.toLowerCase().includes(plain);
  }
}

const within = (value, usual, most) => Math.min(Math.max(Math.trunc(Number(value)) || usual, 1), most);

async function onAllowedSites(list) {
  const sites = await allowedSites();
  return list.filter((item) => sites.includes(item.site));
}

const recordingNote = (log) => `Recorded since ${new Date(log.since).toLocaleTimeString()}. Load the page again to see what came before.`;

async function consoleMessages(ctx) {
  await during(ctx, attach(ctx.tab));
  const log = recorded.get(ctx.tab);
  if (!log.console) {
    log.console = true;
    log.site ||= siteOf((await chrome.tabs.get(ctx.tab)).url);
    await cdp(ctx, "Runtime.enable");
    await cdp(ctx, "Log.enable");
    await sleep(ctx, 100);
  }
  const { pattern, only_errors, limit, clear } = ctx.args;
  const fits = matcher(pattern);
  const all = (await onAllowedSites(log.messages)).filter((m) => (!only_errors || m.level === "error" || m.level === "assert") && fits(m.text));
  const shown = all.slice(-within(limit, 50, 200));
  if (clear) log.messages.length = 0;
  if (!shown.length) return { text: `No ${only_errors ? "errors" : "messages"}${pattern ? ` that match ${pattern}` : ""} in the console. ${recordingNote(log)}` };
  return { text: `${shown.map((m) => `${new Date(m.at).toLocaleTimeString()} ${m.level}: ${redact(m.text)}`).join("\n")}${all.length > shown.length ? `\n(last ${shown.length} of ${all.length})` : ""}` };
}

const headerLines = (headers) => Object.entries(headers || {}).map(([name, value]) => `  ${name}: ${SECRET_HEADER.test(name) ? HIDDEN : redact(value).slice(0, 300)}`).join("\n");

async function networkRequests(ctx) {
  await during(ctx, attach(ctx.tab));
  const log = recorded.get(ctx.tab);
  const { pattern, only_errors, limit, request_id, max_chars } = ctx.args;
  const all = await onAllowedSites([...log.requests.values()]);
  if (request_id) {
    const r = all.find((x) => x.id === String(request_id));
    if (!r) throw new Error(`No request ${request_id} is recorded. Call network_requests for the list.`);
    const most = within(max_chars, 10_000, 40_000);
    let body = "The body has not arrived yet.";
    if (r.done) {
      const got = await cdp(ctx, "Network.getResponseBody", { requestId: r.id }).catch(() => (checkOpen(ctx), null));
      body = !got ? "The browser no longer has this body." : got.base64Encoded ? `Not text (${r.mime}).` : redact(got.body.slice(0, 1_000_000));
      if (body.length > most) body = `${body.slice(0, most)}\n(cut at ${most} of ${body.length} characters)`;
    }
    return { text: `${r.method} ${redact(r.url)}\nStatus ${r.status}${r.why ? ` ${r.why}` : ""}, ${r.type}, ${r.mime || "no type"}\n\nRequest headers\n${headerLines(r.sent)}${r.body ? `\n\nSent\n${redact(r.body.slice(0, 100_000)).replace(SECRET_FORM, `$1$2${HIDDEN}`).slice(0, 4000)}` : ""}\n\nResponse headers\n${headerLines(r.got)}\n\nBody\n${body}` };
  }
  const fits = matcher(pattern);
  const list = all.filter((r) => (!only_errors || r.failed || Number(r.status) >= 400) && fits(r.url));
  const shown = list.slice(-within(limit, 50, 200));
  if (!shown.length) return { text: `No ${only_errors ? "failed requests" : "requests"}${pattern ? ` that match ${pattern}` : ""}. ${recordingNote(log)}` };
  return { text: `${shown.map((r) => `${r.id}: ${r.method} ${r.status} ${r.type}${r.ms != null ? ` ${r.ms} ms` : ""} ${redact(r.url).slice(0, 300)}${r.why ? ` (${r.why})` : ""}`).join("\n")}${list.length > shown.length ? `\n(last ${shown.length} of ${list.length})` : ""}\nPass request_id to see one with its headers and body.` };
}
