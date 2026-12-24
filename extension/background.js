// Talks to the Alter desktop app's local bridge. Content scripts run in the
// page origin (https) and can't reach http://localhost (mixed content), so all
// bridge calls funnel through this service worker, which holds the token.

importScripts("shared.js");

const BRIDGE = "http://127.0.0.1:8765";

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
  if (res.status === 404 && body.error === "not found") body.error = "Alter is older than this extension. Update Alter.";
  return { ok: res.ok, status: res.status, body };
}

importScripts("tabs.js");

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
  const { models } = await chrome.storage.local.get("models");
  const connectionId = models && models.grammar;
  if (!connectionId) {
    await badge(false);
    chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => alert("Pick a grammar model in the Alter extension settings first.") });
    return;
  }
  const tell = (m) =>
    chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (x) => alert("Alter: " + x), args: [m] });
  let r;
  try {
    r = await bridge("/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId, system: GRAMMAR_SYSTEM, prompt: text }),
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
  if (sender.url === chrome.runtime.getURL("options.html") || sender.url === chrome.runtime.getURL("popup.html")) return true;
  if (sender.frameId !== 0) return false;
  const { origin, protocol } = new URL(sender.url);
  if (!["https:", "http:"].includes(protocol) || (sender.origin && sender.origin !== origin)) return false;
  if (msg.type === "run") return !msg.agent && !msg.includeMemory && !msg.model && !msg.runId;
  const common = ["agent-start", "agent-poll", "cancel", "support-start", "open-chat", "feedback", "feedback-remove"];
  if (origin === "https://github.com") {
    return common.includes(msg.type) || ["gh", "gh-bot", "gh-checks", "pr-reviewed", "pr-threads", "open-options", "cli-update", "repro-info"].includes(msg.type);
  }
  if (!common.includes(msg.type) && !["ticket-context", "support-prompt", "assistant", "fr-write"].includes(msg.type)) return false;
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
      if (!["update", "agent-poll", "cancel"].includes(msg.type) && (await stale())) {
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
      } else if (msg.type === "support-start" || msg.type === "support-prompt") {
        const r = await bridge("/support", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ticket: msg.ticket, verb: msg.verb, connectionId: msg.connectionId, site: msg.site, voice: msg.voice,
            transcript: msg.transcript, question: msg.question, resume: msg.resume, images: msg.images, issue: msg.issue, model: msg.model, runId: msg.runId, includeMemory: msg.includeMemory,
            renderOnly: msg.type === "support-prompt",
            url: (sender.tab && sender.tab.url) || "",
          }),
        });
        sendResponse(r.ok ? { ok: true, runId: r.body.runId, prompt: r.body.prompt, system: r.body.system } : { ok: false, error: r.body.error || hint(r) });
      } else if (msg.type === "ticket-context") {
        const r = await bridge("/ticket-context", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket: msg.ticket }) });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: r.body && r.body.error ? r.body.error : hint(r) });
      } else if (msg.type === "pr-reviewed") {
        const r = await bridge("/pr-reviewed", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repo: msg.repo, num: String(msg.num) }) });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: hint(r) });
      } else if (msg.type === "pr-threads") {
        const r = await bridge("/pr-threads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repo: msg.repo, num: String(msg.num) }) });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: hint(r) });
      } else if (msg.type === "open-options") {
        chrome.runtime.openOptionsPage();
        sendResponse({ ok: true });
      } else if (msg.type === "repro-info") {
        const r = await bridge("/repro-info");
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: hint(r) });
      } else if (msg.type === "connections") {
        const r = await bridge("/connections");
        if (r.ok) await repairModels(r.body);
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: hint(r) });
      } else if (msg.type === "gh-checks") {
        const r = await bridge("/gh-checks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ repo: msg.repo, num: msg.num }),
        });
        sendResponse(r.ok ? { ok: true, text: r.body.output || "" } : { ok: false, error: hint(r) });
      } else if (msg.type === "gh") {
        const r = await bridge("/gh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ repo: msg.repo, num: msg.num, body: msg.body, event: msg.event, comments: msg.comments || [], head: msg.head || "" }),
        });
        sendResponse(r.ok ? { ok: true, note: r.body.note || "" } : { ok: false, stale: !!r.body.stale, error: r.body.error || hint(r) });
      } else if (msg.type === "gh-bot") {
        const json = JSON.stringify(msg.review || {});
        const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
        const r = await bridge("/gh-bot", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ repo: msg.repo, num: msg.num, review_b64: b64, head: msg.head || "" }),
        });
        sendResponse(r.ok ? { ok: true, note: r.body.note || "" } : { ok: false, stale: !!r.body.stale, error: r.body.error || hint(r) });
      } else if (msg.type === "run") {
        const r = await bridge("/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            connectionId: msg.connectionId,
            system: msg.system,
            prompt: msg.prompt,
            agent: msg.agent,
            includeMemory: msg.includeMemory,
            model: msg.model,
            runId: msg.runId,
          }),
        });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: r.body.error || hint(r) });
      } else if (msg.type === "agent-start") {
        const r = await bridge("/agent-start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            connectionId: msg.connectionId,
            system: msg.system,
            prompt: msg.prompt,
            includeMemory: msg.includeMemory,
            model: msg.model,
            runId: msg.runId,
            mode: msg.mode,
            resume: msg.resume,
            label: msg.runLabel || "",
            url: (sender.tab && sender.tab.url) || "",
            kind: msg.kind || "",
          }),
        });
        sendResponse(r.ok ? { ok: true, runId: r.body.runId } : { ok: false, error: r.body.error || hint(r) });
      } else if (msg.type === "agent-poll") {
        const r = await bridge("/agent-poll", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runId: msg.runId }),
        });
        sendResponse(r.ok ? { ok: true, data: r.body } : { ok: false, error: hint(r) });
      } else if (msg.type === "open-chat") {
        const r = await bridge("/open-chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: msg.prompt, title: msg.title, connectionId: msg.connectionId, model: msg.model }),
        });
        sendResponse(r.ok ? { ok: true } : { ok: false, error: r.body.error || hint(r) });
      } else if (msg.type === "assistant") {
        const r = await bridge("/assistant", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ task: msg.task }),
        });
        sendResponse(r.ok ? { ok: true } : { ok: false, error: r.body.error || hint(r) });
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
  if (r.unpaired) return "Not paired. Add your token in the Alter extension settings.";
  if (r.status === 401) return "The token does not match, or Alter is older than this extension. Copy the token again, then update Alter.";
  return (r.body && r.body.error) || "Bridge error " + r.status;
}

async function repairModels(conns) {
  const { models } = await chrome.storage.local.get("models");
  if (!models || !Array.isArray(conns) || !conns.length) return;
  const claude = conns.find((c) => c.isClaudeCode);
  let changed = false;
  for (const a of ["prReview", "support"]) {
    if (models[a] && claude && !conns.some((c) => c.id === models[a])) {
      models[a] = claude.id;
      changed = true;
    }
  }
  if (changed) await chrome.storage.local.set({ models });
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
    { id, matches: [origin + "/*"], js: ["shared.js", "support.js"], css: ["support.css"], runAt: "document_idle" },
  ]);
}
chrome.runtime.onInstalled.addListener(() => void registerHelpdesk());
chrome.runtime.onStartup.addListener(() => void registerHelpdesk());
chrome.storage.onChanged.addListener((c) => {
  if (c.helpdeskSite) void registerHelpdesk();
});

// Auto-review: a "review requested" / "assigned" entry in the GitHub notifications
// feed starts the same review the panel would, keeps its runId under the PR key
// so opening the PR page reconnects to it, and posts the result as the review bot
// (or only notifies when auto-post is off).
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
  const { autoReview } = await chrome.storage.local.get("autoReview");
  if (autoReview) {
    chrome.alarms.create(AUTO_ALARM, { periodInMinutes: 1, delayInMinutes: 0.1 });
    chrome.alarms.create(REPLY_ALARM, { periodInMinutes: 5, delayInMinutes: 0.5 });
  } else {
    chrome.alarms.clear(AUTO_ALARM);
    chrome.alarms.clear(REPLY_ALARM);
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
  const connectionId = models && models.prReview;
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
    const prompt = `Review ${key} with the frappe-pr-review skill.\n\nRead the PR author's GitHub handle from \`gh pr view\` and address them by it.\n\n`;
    const s = await bridge("/agent-start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId, system: ALTER.REVIEW_SYSTEM, prompt, includeMemory: true, model: claudeModel || undefined, runId, label: `Auto review ${key}`, url: pr.url, kind: "review", mode: "auto" }),
    });
    if (!s.ok) continue;
    await patchStore("pr_active_runs", (s) => {
      s[key] = { key, runId, connectionId, model: claudeModel || undefined, label: "review", head: chk.body.head || "", auto: true };
    });
    await patchStore(AUTO_STORE, (s) => {
      s[key] = { runId, url: pr.url, title: pr.title, ts: Date.now(), updated: Date.parse(pr.updated), lastRequest: chk.body.lastRequest, head: chk.body.head || "", trusted: !!chk.body.authorTrusted, notified: false };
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
        if (rec.kind === "reply") delete s[key];
        else Object.assign(s[key], { runId: null, updated: 0 });
      });
      notify("lost-" + rec.runId, `${rec.kind === "reply" ? "Reply" : "Review"} for #${num} was interrupted`, "Alter restarted during the run. It starts again on the next check.", rec.url);
      continue;
    }
    if (p.error) notify("done-" + rec.runId, `Review failed for #${num}`, p.error.slice(0, 120), rec.url);
    else {
      const verdict = ((p.text || "").split("\n").find((l) => l.trim()) || "Review ready").replace(/[*_`#]/g, "").slice(0, 120);
      const { autoReviewPost } = await chrome.storage.local.get("autoReviewPost");
      // Auto-posting needs a bot account; with none set the review is yours to
      // post by hand, so don't dispatch a workflow that would just fail.
      const info = await bridge("/repro-info");
      const hasBot = !!(info.ok && info.body && info.body.bot);
      const held = !rec.trusted;
      const j = autoReviewPost !== false && hasBot && !held ? ALTER.reviewJson(p.text) : null;
      const replies = (j && Array.isArray(j.replies) ? j.replies : []).filter((x) => x && typeof x.in_reply_to === "number" && (x.body || "").trim());
      const discussion = (j && Array.isArray(j.discussion) ? j.discussion : []).filter((x) => typeof x === "string" && x.trim());
      if (j && (j.comments.length || (j.body || "").trim() || replies.length || discussion.length || ALTER.resolveIds(j).length)) {
        const [repo, prNum] = key.split("#");
        const review = { event: ALTER.botEvent(j), body: j.body || "", comments: j.comments.map((c) => ({ path: c.path, line: c.line, side: "RIGHT", body: c.body })), replies, discussion, resolve: ALTER.resolveIds(j) };
        const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(review))));
        const post = await bridge("/gh-bot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repo, num: prNum, review_b64: b64, head: rec.head || "" }) });
        if (!post.ok && post.body && post.body.stale) {
          notify("stale-" + rec.runId, `#${num} changed during the review`, "New commits landed while it was being reviewed, so nothing was posted. It will be reviewed again.", rec.url);
          await patchStore(AUTO_STORE, (s) => {
            if (s[key] && s[key].runId === rec.runId) Object.assign(s[key], { runId: null, updated: 0 });
          });
          continue;
        }
        if (post.ok) {
          await patchStore(AUTO_STORE, (s) => {
            if (s[key] && s[key].runId === rec.runId) s[key].sent = { at: new Date().toISOString(), by: info.body.bot };
          });
        }
        notify("done-" + rec.runId, post.ok ? `${rec.kind === "reply" ? "Reply" : "Review"} sent to the review bot for #${num}` : `${rec.kind === "reply" ? "Reply" : "Review"} ready for #${num}, bot post failed`, post.ok ? verdict : (post.body.error || "").slice(0, 120), rec.url);
      } else notify("done-" + rec.runId, `${rec.kind === "reply" ? "Reply" : "Review"} ready for #${num}${held && autoReviewPost !== false && hasBot ? (rec.kind === "reply" ? ", not posted" : ", post it from the PR page") : ""}`, verdict, rec.url);
    }
  }
  if (!pending) chrome.alarms.clear(AUTO_POLL);
}

// A human answered one of the bot's asks: read the thread, judge it, answer in
// the thread. One reply per comment, never to the bot's or the user's own.
const REPLY_ALARM = "alter-auto-replies";
async function autoReplyTick() {
  const { models, claudeModel, autoReview, autoReviewPost } = await chrome.storage.local.get(["models", "claudeModel", "autoReview", "autoReviewPost"]);
  const connectionId = models && models.prReview;
  if (!autoReview || !connectionId || autoReviewPost === false) return;
  const r = await bridge("/bot-replies", { signal: AbortSignal.timeout(170_000) });
  if (!r.ok || !Array.isArray(r.body)) return;
  let started = 0;
  for (const pr of r.body) {
    for (const t of pr.threads || []) {
      const key = `${pr.repo}#${pr.num}#c${t.commentId}`;
      if ((await readStore(AUTO_STORE))[key]) continue;
      if (!t.trusted) {
        await patchStore(AUTO_STORE, (s) => {
          s[key] = { url: t.url, title: pr.title, ts: Date.now(), notified: true, kind: "reply" };
        });
        notify("reply-" + t.commentId, `${t.author} answered on #${pr.num}`, "Not an owner, member or collaborator, so no automatic answer. Open the comment to answer it.", t.url);
        continue;
      }
      const runId = crypto.randomUUID();
      const where = t.kind === "conversation"
        ? `conversation comment ${t.commentId} on ${pr.repo}#${pr.num} (by ${t.author}, ${t.url}), which has no review thread — put your answer in \`discussion\` as one plain comment, and if it disputes an inline ask of yours that they are right about, resolve that thread too`
        : `thread ${t.commentId} on ${pr.repo}#${pr.num} (${t.path}:${t.line}, answered by ${t.author}) — answer in \`replies\``;
      const prompt = `Reply to ${where}, with section 8 of the frappe-pr-review skill.\n\n`;
      const s = await bridge("/agent-start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId, system: ALTER.REVIEW_SYSTEM, prompt, includeMemory: true, model: claudeModel || undefined, runId, label: `Reply on ${pr.repo}#${pr.num}`, url: t.url || "", kind: "reply", mode: "auto" }),
      });
      if (!s.ok) continue;
      await patchStore(AUTO_STORE, (s) => {
        s[key] = { runId, url: t.url, title: pr.title, ts: Date.now(), trusted: !!t.trusted, notified: false, kind: "reply" };
      });
      notify("start-" + runId, `Reading a reply on #${pr.num}`, t.kind === "conversation" ? `${t.author} answered in the conversation` : `${t.author} answered at ${t.path}:${t.line}`, t.url);
      started++;
    }
  }
  if (started) chrome.alarms.create(AUTO_POLL, { periodInMinutes: 0.5 });
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === REPLY_ALARM) autoReplyTick().catch(() => {});
  if (a.name === AUTO_ALARM) autoReviewTick().catch(() => {});
  if (a.name === AUTO_POLL) autoPollTick().catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => void syncAutoReview());
chrome.runtime.onStartup.addListener(() => void syncAutoReview());
chrome.storage.onChanged.addListener((c) => {
  if (c.autoReview) syncAutoReview();
});
