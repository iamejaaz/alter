// Talks to the Alter desktop app's local bridge. Content scripts run in the
// page origin (https) and can't reach http://localhost (mixed content), so all
// bridge calls funnel through this service worker, which holds the token.

importScripts("base.js");

const BRIDGE = "http://127.0.0.1:8765";
const TOO_OLD = "Alter is older than this extension. Update Alter.";

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sign(token, parts) {
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", text.encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, text.encode(parts.join("\n"))));
}

async function bridge(path, opts = {}) {
  const { token } = await chrome.storage.local.get("token");
  if (!token) return { ok: false, status: 401, unpaired: true, body: {} };
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const time = String(Date.now());
  const res = await fetch(BRIDGE + path, {
    ...opts,
    redirect: "error",
    signal: opts.signal || AbortSignal.timeout(180_000),
    headers: {
      ...(opts.headers || {}),
      "X-Alter-Nonce": nonce,
      "X-Alter-Time": time,
      "X-Alter-Sign": await sign(token, [opts.method || "GET", path, nonce, time, opts.body || ""]),
    },
  });
  const text = await res.text();
  if (res.headers.get("X-Alter-Proof") !== (await sign(token, [nonce, String(res.status), text]))) return { ok: false, status: 401, body: {} };
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {}
  if (res.status === 404 && body.error === "not found") body.error = TOO_OLD;
  return { ok: res.ok, status: res.status, body };
}

importScripts("tabs.js");

const PAIR = "pair";
const linked = (state, more) => ({ state, ...more });

async function pairPost(path, body) {
  const res = await fetch(BRIDGE + path, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

function browserName() {
  const brands = (navigator.userAgentData?.brands || []).map((b) => b.brand);
  if (/\bOPR\//.test(navigator.userAgent)) return "Opera";
  if (/\bVivaldi\//.test(navigator.userAgent)) return "Vivaldi";
  const known = { Brave: "Brave", "Microsoft Edge": "Edge", "Google Chrome": "Chrome", Chromium: "Chromium" };
  return known[Object.keys(known).find((b) => brands.includes(b))] || "";
}

async function askPair() {
  const now = await pairState();
  if (["connected", "waiting", "check", "closed"].includes(now.state)) return now;
  const r = await pairPost("/pair", { browser: browserName() }).catch(() => null);
  if (!r) return linked("closed");
  if (r.status === 401) return linked("old");
  if (!r.body.id) return linked("refused", { error: r.body.error });
  const { id, code, seconds } = r.body;
  await chrome.storage.session.set({ [PAIR]: { id, code, until: Date.now() + seconds * 1000 } });
  return linked("waiting", { code });
}

async function pairState() {
  const { [PAIR]: open } = await chrome.storage.session.get(PAIR);
  if (open?.token) {
    if (Date.now() < open.until) return linked("check", { code: open.code });
    await chrome.storage.session.remove(PAIR);
    return linked("expired");
  }
  if (!open) {
    const r = await bridge("/connections").catch(() => null);
    return linked(!r ? "closed" : r.ok ? "connected" : r.unpaired ? "unpaired" : "mismatch");
  }
  const r = await pairPost("/pair/status", { id: open.id }).catch(() => null);
  if (r?.body.state === "waiting") return linked("waiting", { code: open.code });
  await chrome.storage.session.remove(PAIR);
  if (!r) return linked("closed");
  if (r.body.state === "denied") return linked("denied");
  if (!r.body.token) return Date.now() < open.until ? askPair() : linked("expired");
  await chrome.storage.session.set({ [PAIR]: { ...open, token: r.body.token } });
  return linked("check", { code: open.code });
}

async function endPair(same) {
  const now = await pairState();
  if (now.state !== "check") return now;
  const { token } = (await chrome.storage.session.get(PAIR))[PAIR];
  await chrome.storage.session.remove(PAIR);
  if (!same) return linked("different");
  await chrome.storage.local.set({ token });
  pollTabs();
  return linked("connected");
}

const openWelcome = () => chrome.tabs.create({ url: chrome.runtime.getURL("options.html") + "#welcome" });
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === "install" && !(await chrome.storage.local.get("token")).token) openWelcome();
});

async function filesChanged() {
  const loaded = chrome.runtime.getManifest().version_name;
  if (!loaded) return false;
  const now = await fetch(chrome.runtime.getURL("manifest.json"), { cache: "no-store" }).then((r) => r.json()).catch(() => null);
  return !!now && now.version_name !== loaded;
}
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== TABS_ALARM || !(await filesChanged())) return;
  const working = typeof running === "undefined" ? busy : running.size;
  if (!working && !(await chrome.storage.session.get(PAIR))[PAIR]) chrome.runtime.reload();
});

// Right-click "Fix grammar with Alter" — the browser hands us the exact
// selection (info.selectionText), so this works in any editor GitHub uses,
// shadow DOM or not, with no selection-detection guesswork.
const GRAMMAR_SYSTEM =
  "You are a precise copy editor. Fix spelling, grammar, and punctuation. Preserve meaning, tone, and formatting. Do not add, remove, or rephrase beyond fixing errors. " +
  ALTER.NO_DASH +
  " Reply with ONLY the corrected text, no quotes, no commentary.";

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "alter-fix-grammar",
      title: "Fix grammar with Alter",
      contexts: ["editable"],
    });
    chrome.contextMenus.create({
      id: "alter-share-tab",
      title: "Let Alter use this tab",
      contexts: ["page"],
    });
  });
}
chrome.runtime.onInstalled.addListener(createMenus);
chrome.runtime.onStartup.addListener(createMenus);

// Injected into the page to swap the current selection for the corrected text.
function replaceSelectionInPage(corrected, original) {
  const flat = (text) => String(text || "").replace(/\s+/g, " ").trim();
  function deepActive() {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }
  const el = deepActive();
  if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT")) {
    // Only replace a real range — never insertText into an input with a
    // collapsed selection, which would append the fix alongside the original.
    if (el.selectionStart != null && el.selectionEnd > el.selectionStart && flat(el.value.slice(el.selectionStart, el.selectionEnd)) === flat(original)) {
      if (document.execCommand("insertText", false, corrected)) return true;
      el.setRangeText(corrected, el.selectionStart, el.selectionEnd, "end");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }
    return false;
  }
  // contenteditable / rich editors: insertText replaces the live selection.
  const root = el && el.getRootNode();
  const sel = (root && root.getSelection && root.getSelection()) || window.getSelection();
  if (!sel || flat(sel) !== flat(original)) return false;
  const ok = document.execCommand && document.execCommand("insertText", false, corrected);
  return !!ok;
}

// A small badge pinned to the selection while the fix is in flight. Even a fast
// model leaves a beat of nothing, which reads as "the click did not register".
function grammarBadgeInPage(show) {
  const ID = "alter-grammar-busy";
  document.getElementById(ID)?.remove();
  if (!show) return;
  const sel = window.getSelection();
  let r = null;
  try {
    r = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
  } catch (_) {}
  const el = document.activeElement;
  if ((!r || (!r.width && !r.height)) && el) r = el.getBoundingClientRect();
  if (!r) return;
  const b = document.createElement("div");
  b.id = ID;
  b.textContent = "Fixing…";
  b.style.cssText = `position:fixed;left:${Math.max(8, r.left)}px;top:${Math.max(8, r.top - 26)}px;z-index:2147483647;
    background:#16161a;color:#c9c9d1;border:1px solid #34343c;border-radius:6px;padding:2px 7px;
    font:11px/1.6 -apple-system,system-ui,sans-serif;pointer-events:none;box-shadow:0 4px 14px rgba(0,0,0,.4);
    opacity:0;transition:opacity .12s ease`;
  document.body.appendChild(b);
  requestAnimationFrame(() => (b.style.opacity = "1"));
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "alter-share-tab" && tab && tab.id != null) return void shareTab(tab.id);
  if (info.menuItemId !== "alter-fix-grammar") return;
  const text = (info.selectionText || "").trim();
  if (!text || !tab) return;
  const badge = (show) =>
    chrome.scripting
      .executeScript({ target: { tabId: tab.id }, func: grammarBadgeInPage, args: [show] })
      .catch(() => {});
  badge(true);
  // Keep the worker alive through a slow model — MV3 idles it out after ~30s.
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  setTimeout(() => clearInterval(keepAlive), 190_000);
  const tell = (m) =>
    chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (x) => alert("Alter: " + x), args: [m] });
  let r;
  try {
    const picked = await modelFor("grammar");
    if (!picked.connectionId) {
      await badge(false);
      await tell(picked.error);
      if (picked.setup) chrome.runtime.openOptionsPage();
      return;
    }
    r = await bridge("/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId: picked.connectionId, system: GRAMMAR_SYSTEM, prompt: text }),
    });
  } catch {
    await badge(false);
    tell("Can't reach Alter. Is the app running?");
    return;
  }
  if (!r.ok || !r.body.content) {
    await badge(false);
    tell(r.body.error ? ALTER.humanizeErr(r.body.error) : hint(r));
    return;
  }
  await badge(false);
  const done = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: replaceSelectionInPage, args: [r.body.content, text] }).catch(() => null);
  if (done && done[0] && done[0].result === false) tell("The text or the selection changed while it was being fixed, so nothing was replaced. Select it and try again.");
});

async function stale() {
  if (chrome.runtime.getManifest().version_name) return filesChanged();
  const { loadedVersion, checkedAt } = await chrome.storage.session.get(["loadedVersion", "checkedAt"]);
  if (loadedVersion && checkedAt && Date.now() - checkedAt < 15000) return false;
  const r = await bridge("/ext-version", { signal: AbortSignal.timeout(3000) }).catch(() => null);
  const v = r && r.ok && r.body && r.body.version;
  if (!v) return false;
  await chrome.storage.session.set({ checkedAt: Date.now() });
  if (!loadedVersion || loadedVersion === v) {
    if (!loadedVersion) await chrome.storage.session.set({ loadedVersion: v });
    return false;
  }
  const { reloadedAt } = await chrome.storage.local.get("reloadedAt");
  if (reloadedAt && Date.now() - reloadedAt < 120000) {
    await chrome.storage.session.set({ loadedVersion: v });
    return false;
  }
  await chrome.storage.local.set({ reloadedAt: Date.now() });
  return true;
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.session.remove(["loadedVersion", "checkedAt"]);
  for (const cs of chrome.runtime.getManifest().content_scripts || []) {
    if (cs.matches.some((m) => m.startsWith("http://*") || m === "https://*/*")) continue;
    chrome.tabs.query({ url: cs.matches }, (tabs) => {
      for (const tab of tabs || []) {
        if (cs.css) chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: cs.css }).catch(() => {});
        chrome.scripting.executeScript({ target: { tabId: tab.id }, files: cs.js }).catch(() => {});
      }
    });
  }
});

async function permitted(msg, sender) {
  if (sender.id !== chrome.runtime.id || !sender.url || !msg) return false;
  if (["options.html", "popup.html"].some((page) => sender.url.split("#")[0] === chrome.runtime.getURL(page))) return true;
  if (sender.frameId !== 0) return false;
  const { origin, protocol } = new URL(sender.url);
  if (!["https:", "http:"].includes(protocol) || (sender.origin && sender.origin !== origin)) return false;
  if (msg.type === "run") return !msg.agent && !msg.includeMemory && !msg.model && !msg.runId;
  if (msg.type === "open-options") return true;
  const common = ["panels", "panel-run", "agent-poll", "cancel", "cli-update", "feedback", "feedback-remove"];
  if (origin === "https://github.com") return common.includes(msg.type) || ["gh", "pr-reviewed"].includes(msg.type);
  if (!common.includes(msg.type) && !["ticket-context", "fr-write"].includes(msg.type)) return false;
  if (origin === "https://support.frappe.io") return true;
  const { helpdeskSite } = await chrome.storage.local.get("helpdeskSite");
  return protocol === "https:" && origin === helpdeskSite;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
    try {
      if (!(await permitted(msg, sender))) {
        sendResponse({ ok: false, error: "This page cannot use that Alter action." });
        return;
      }
      if (!["update", "agent-poll", "cancel", "pair", "pair-state", "pair-end", "welcome"].includes(msg.type) && (await stale())) {
        sendResponse({ ok: false, error: "Alter's extension just got new code and is reloading. Refresh this page, then try again." });
        setTimeout(() => chrome.runtime.reload(), 300);
        return;
      }
      if (msg.type === "share-tab") {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (!tab || !/^https?:/.test(tab.url || "")) sendResponse({ ok: false, error: "Open a web page first." });
        else {
          await shareTab(tab.id);
          sendResponse({ ok: true });
        }
      } else if (msg.type === "panels") {
        const { list, error } = await loadPanels();
        const { origin } = new URL(sender.url);
        const { helpdeskSite } = await chrome.storage.local.get("helpdeskSite");
        const here = (p) => p.sites.includes(origin) || (p.helpdesk && origin === helpdeskSite);
        sendResponse(list ? { ok: true, data: list.panels.filter(here), missing: missingPlugins(list), auto: autoMissing(list) } : { ok: false, error, old: error === TOO_OLD });
      } else if (msg.type === "panel-run") {
        const { key, action, ref, connectionId, model, runId, start, answer, turns, question, interrupted, images, resume, author, prLink } = msg;
        const r = await bridge("/panel-run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key, action, ref, connectionId, model, runId, start, answer, turns, question, interrupted, images, resume, author, prLink, url: (sender.tab && sender.tab.url) || "" }),
        });
        sendResponse(r.ok ? { ok: true, runId: r.body.runId } : { ok: false, error: r.body.error || hint(r) });
      } else if (msg.type === "ticket-context") {
        const r = await bridge("/ticket-context", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket: msg.ticket }) });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: r.body && r.body.error ? r.body.error : hint(r) });
      } else if (msg.type === "pr-reviewed") {
        const r = await bridge("/pr-reviewed", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repo: msg.repo, num: String(msg.num) }) });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: hint(r) });
      } else if (msg.type === "pair" || msg.type === "pair-state") {
        sendResponse(await (msg.type === "pair" ? askPair() : pairState()));
      } else if (msg.type === "pair-end") {
        sendResponse(await endPair(msg.same === true));
      } else if (msg.type === "welcome") {
        openWelcome();
        sendResponse({ ok: true });
      } else if (msg.type === "open-options") {
        chrome.runtime.openOptionsPage();
        sendResponse({ ok: true });
      } else if (msg.type === "connections") {
        const r = await bridge("/connections");
        if (r.ok) await repairModels(r.body);
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: hint(r) });
      } else if (msg.type === "gh") {
        const r = await bridge("/gh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ repo: msg.repo, num: msg.num, body: msg.body, event: msg.event, comments: msg.comments || [], head: msg.head || "" }),
        });
        sendResponse(r.ok ? { ok: true, note: r.body.note || "" } : { ok: false, stale: !!r.body.stale, error: r.body.error || hint(r) });
      } else if (msg.type === "run") {
        const picked = await modelFor(msg.action);
        if (!picked.connectionId) return sendResponse({ ok: false, ...picked });
        const r = await bridge("/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            connectionId: picked.connectionId,
            system: msg.system,
            prompt: msg.prompt,
          }),
        });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: r.body.error || hint(r) });
      } else if (msg.type === "agent-poll") {
        const r = await bridge("/agent-poll", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runId: msg.runId }),
        });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: hint(r) });
      } else if (msg.type === "runs") {
        const r = await bridge("/runs");
        sendResponse(r.ok && Array.isArray(r.body) ? { ok: true, data: r.body } : { ok: false, error: hint(r) });
      } else if (msg.type === "update") {
        const r = await bridge("/update", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        sendResponse(r.body && r.body.ok ? { ok: true, data: r.body } : { ok: false, error: (r.body && r.body.error) || hint(r), url: r.body && r.body.url });
      } else if (msg.type === "cli-update") {
        const r = await bridge("/cli-update", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: msg.kind || "claude" }) });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: (r.body && r.body.error) || hint(r) });
      } else if (msg.type === "feedback" || msg.type === "feedback-remove") {
        const r = await bridge("/" + msg.type, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ area: msg.area, ref: msg.ref, text: msg.text, id: msg.id }),
        });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: (r.body && r.body.error) || hint(r) });
      } else if (msg.type === "dismiss") {
        const r = await bridge("/dismiss", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runId: msg.runId }),
        });
        sendResponse(r.ok ? { ok: true } : { ok: false, error: hint(r) });
      } else if (msg.type === "cancel") {
        const r = await bridge("/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runId: msg.runId }),
        });
        sendResponse(r.ok ? { ok: true } : { ok: false, error: r.body.error || hint(r) });
      } else if (msg.type === "fr-write") {
        const r = await bridge("/fr-write", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(msg.write),
        });
        sendResponse(r.ok ? { ok: true, output: r.body.output || "" } : { ok: false, error: r.body.error || hint(r) });
      } else {
        sendResponse({ ok: false, error: "Unknown request type: " + msg.type });
      }
    } catch (e) {
      sendResponse({ ok: false, error: "Can't reach Alter. Is the app running?" });
    } finally {
      clearInterval(keepAlive);
    }
  })();
  return true; // keep the channel open for the async reply
});

function hint(r) {
  if (r.unpaired) return "Not connected to Alter. Open the Alter extension settings and click Connect.";
  if (r.status === 401) return "This browser is no longer connected to Alter. Open the Alter extension settings and click Connect.";
  return (r.body && r.body.error) || "Bridge error " + r.status;
}

const missingPlugins = (list) => (list.missing || []).map((x) => ({ name: x.name, text: `${x.do === "update" ? "Update" : "Install"} ${x.name} in Alter, Settings, Plugins to get the browser buttons back.` }));
const autoPanel = (list) => list.panels.find((p) => p.auto && p.sites.includes("https://github.com"));
const autoMissing = (list) => (autoPanel(list) ? "" : missingPlugins(list).find((x) => x.name === "Frappe")?.text || "Install Frappe in Alter, Settings, Plugins to use auto review.");

async function loadPanels() {
  const r = await bridge("/panels").catch(() => null);
  if (r && r.ok && Array.isArray(r.body.panels)) await chrome.storage.local.set({ panels: r.body });
  const { panels } = await chrome.storage.local.get("panels");
  return { list: panels, error: r ? hint(r) : "Can't reach Alter. Is the app running?" };
}

async function repairModels(conns) {
  if (!Array.isArray(conns) || !conns.length) return;
  const { models = {} } = await chrome.storage.local.get("models");
  const claude = conns.find((c) => c.isClaudeCode);
  for (const a of ["prReview", "grammar", "support", "summarize"]) {
    const needsAgent = a === "prReview" || a === "support";
    const eligible = needsAgent ? conns.filter((c) => c.isAgent || c.isClaudeCode) : conns;
    if (models[a] === "" || eligible.some((c) => c.id === models[a])) continue;
    if (eligible.length === 1 || !needsAgent) models[a] = (claude || eligible[0]).id;
    else if (claude && (models[a] || a === "support")) models[a] = claude.id;
    else delete models[a];
  }
  await chrome.storage.local.set({ models });
}

async function modelFor(action) {
  const { token, models } = await chrome.storage.local.get(["token", "models"]);
  if (!token) return { setup: true, error: "Connect Alter first." };
  if (models?.[action]) return { connectionId: models[action] };
  if (models?.[action] !== "") {
    const r = await bridge("/connections");
    if (!r.ok) return { error: hint(r) };
    if (!r.body.length) return { error: "Add a connection in Alter, Settings, Connections first." };
    await repairModels(r.body);
    const now = (await chrome.storage.local.get("models")).models;
    if (now[action]) return { connectionId: now[action] };
  }
  return { setup: true, error: `Pick a ${action === "grammar" ? "grammar" : "page summary"} model first.` };
}


// A custom helpdesk site (options page) gets the support panel via a dynamically
// registered content script; support.frappe.io stays in the manifest as default.
async function registerHelpdesk() {
  const { helpdeskSite } = await chrome.storage.local.get("helpdeskSite");
  const id = "alter-helpdesk";
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [id] });
  } catch {}
  let origin = "";
  try {
    origin = helpdeskSite ? new URL(helpdeskSite.includes("://") ? helpdeskSite : "https://" + helpdeskSite).origin : "";
  } catch {}
  if (!origin || /support\.frappe\.io$/.test(origin)) return;
  const granted = await chrome.permissions.contains({ origins: [origin + "/*"] });
  if (!granted) return;
  await chrome.scripting.registerContentScripts([
    { id, matches: [origin + "/*"], js: ["base.js", "shared.js", "choice.js", "review.js", "ticket.js", "panel.js"], css: ["choice.css", "panel.css"], runAt: "document_idle" },
  ]);
}
chrome.runtime.onInstalled.addListener(() => void registerHelpdesk());
chrome.runtime.onStartup.addListener(() => void registerHelpdesk());
chrome.storage.onChanged.addListener((c) => {
  if (c.helpdeskSite) void registerHelpdesk();
});

// Auto-review: a "review requested" / "assigned" entry in the GitHub notifications
// feed starts the same review the panel would, keeps its runId under the PR key
// so opening the PR page reconnects to it, and notifies when the review is ready.
const AUTO_ALARM = "alter-auto-review";
const AUTO_POLL = "alter-auto-poll";
const AUTO_STORE = "auto_reviews";

let storeChain = Promise.resolve();
function patchStore(name, change) {
  const next = storeChain.then(async () => {
    const data = (await chrome.storage.local.get(name))[name] || {};
    const out = change(data);
    await chrome.storage.local.set({ [name]: data });
    return out;
  });
  storeChain = next.catch(() => {});
  return next;
}
const readStore = async (name) => (await chrome.storage.local.get(name))[name] || {};

async function syncAutoReview() {
  chrome.alarms.clear("alter-auto-replies");
  const { autoReview } = await chrome.storage.local.get("autoReview");
  if (autoReview) {
    chrome.alarms.create(AUTO_ALARM, { periodInMinutes: 1, delayInMinutes: 0.1 });
  } else {
    chrome.alarms.clear(AUTO_ALARM);
    chrome.alarms.clear(AUTO_POLL);
  }
}

function notify(id, title, message, url) {
  chrome.notifications.create(id, { type: "basic", iconUrl: "icons/icon128.png", title, message, priority: 1 });
  if (url) chrome.storage.session.set({ ["notify:" + id]: url });
}
chrome.notifications.onClicked.addListener(async (id) => {
  const key = "notify:" + id;
  const url = (await chrome.storage.session.get(key))[key];
  if (url) chrome.tabs.create({ url });
  chrome.storage.session.remove(key);
  chrome.notifications.clear(id);
});

async function autoReviewTick() {
  const { models, claudeModel, autoReviewSince } = await chrome.storage.local.get(["models", "claudeModel", "autoReviewSince"]);
  const { list } = await loadPanels();
  if (!list) return;
  const panel = autoPanel(list);
  if (!panel) {
    if (!(await chrome.storage.session.get("autoTold")).autoTold) notify("auto-missing", "Auto review is not running", autoMissing(list));
    return chrome.storage.session.set({ autoTold: true });
  }
  const connectionId = models && models[panel.connection];
  if (!connectionId) return;
  const r = await bridge("/review-requests");
  if (!r.ok || !Array.isArray(r.body)) return;
  let started = 0;
  for (const pr of r.body) {
    const key = `${pr.owner}/${pr.repo}#${pr.num}`;
    const runs = await readStore("pr_active_runs");
    const store = await readStore(AUTO_STORE);
    if (Date.parse(pr.updated) < (autoReviewSince || 0)) continue;
    if (store[key] && (store[key].updated || 0) >= Date.parse(pr.updated)) continue;
    if (runs[key]) {
      const live = await bridge("/agent-poll", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId: runs[key].runId }) });
      if (!live.ok || !live.body.done) continue;
    }
    const chk = await bridge("/pr-reviewed", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repo: `${pr.owner}/${pr.repo}`, num: String(pr.num) }) });
    if (!chk.ok) continue;
    const already = store[key] && store[key].runId && store[key].lastRequest === chk.body.lastRequest;
    if (!chk.body.open || chk.body.reviewed || chk.body.own || already) {
      await patchStore(AUTO_STORE, (s) => {
        s[key] = { ...(s[key] || {}), url: pr.url, title: pr.title, ts: Date.now(), updated: Date.parse(pr.updated), lastRequest: chk.body.lastRequest, notified: s[key] ? s[key].notified : true, skipped: !chk.body.open ? "closed or merged" : chk.body.own ? "own PR" : already ? "run already started for this request" : "already reviewed" };
      });
      continue;
    }
    const runId = crypto.randomUUID();
    const s = await bridge("/panel-run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: panel.key, action: panel.auto, ref: key, url: pr.url, connectionId, model: claudeModel || undefined, runId }),
    });
    if (!s.ok) continue;
    await patchStore("pr_active_runs", (s) => {
      s[key] = { panel: panel.key, action: panel.start[0], start: panel.start[0], runId, connectionId, model: claudeModel || undefined, head: chk.body.head || "", auto: true };
    });
    await patchStore(AUTO_STORE, (s) => {
      s[key] = { runId, url: pr.url, title: pr.title, ts: Date.now(), updated: Date.parse(pr.updated), lastRequest: chk.body.lastRequest, head: chk.body.head || "", notified: false };
    });
    notify("start-" + runId, `Reviewing #${pr.num} (${pr.reason === "assign" ? "assigned" : "review requested"})`, pr.title, pr.url);
    started++;
  }
  const week = 7 * 24 * 3600 * 1000;
  const waiting = await patchStore(AUTO_STORE, (s) => {
    for (const k of Object.keys(s)) if (Date.now() - s[k].ts > week) delete s[k];
    return Object.values(s).some((x) => !x.notified);
  });
  if (started || waiting) chrome.alarms.create(AUTO_POLL, { periodInMinutes: 0.5 });
}

let polling = false;
async function autoPollTick() {
  if (polling) return;
  polling = true;
  try {
    await autoPollOnce();
  } finally {
    polling = false;
  }
}

async function autoPollOnce() {
  const store = await readStore(AUTO_STORE);
  let pending = 0;
  for (const [key, rec] of Object.entries(store)) {
    if (rec.notified) continue;
    const r = await bridge("/agent-poll", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId: rec.runId }) });
    const p = r.ok ? r.body : null;
    if (!p || !p.done) {
      pending++;
      continue;
    }
    const mine = await patchStore(AUTO_STORE, (s) => {
      if (!s[key] || s[key].notified || s[key].runId !== rec.runId) return false;
      s[key].notified = true;
      s[key].doneAt = new Date().toISOString();
      return true;
    });
    if (!mine) continue;
    const num = key.split("#")[1];
    if (p.error === "run not found") {
      await patchStore(AUTO_STORE, (s) => {
        if (!s[key] || s[key].runId !== rec.runId) return;
        Object.assign(s[key], { runId: null, updated: 0 });
      });
      notify("lost-" + rec.runId, `Review for #${num} was interrupted`, "Alter restarted during the run. It starts again on the next check.", rec.url);
      continue;
    }
    if (p.error) notify("done-" + rec.runId, `Review failed for #${num}`, p.error.slice(0, 120), rec.url);
    else {
      const verdict = ((p.text || "").split("\n").find((l) => l.trim()) || "Review ready").replace(/[*_`#]/g, "").slice(0, 120);
      notify("done-" + rec.runId, `Review ready for #${num}`, verdict, rec.url);
    }
  }
  if (!pending) chrome.alarms.clear(AUTO_POLL);
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === AUTO_ALARM) autoReviewTick().catch(() => {});
  if (a.name === AUTO_POLL) autoPollTick().catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => void syncAutoReview());
chrome.runtime.onStartup.addListener(() => void syncAutoReview());
chrome.storage.onChanged.addListener((c) => {
  if (c.autoReview) syncAutoReview();
});
