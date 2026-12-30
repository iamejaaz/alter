void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

importScripts("bridge.js", "open.js", "tabs.js", "plugins.js", "clean.js");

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
  if (["connected", "waiting", "check", "closed", "old"].includes(now.state)) return now;
  await tabsReady.catch(() => {});
  const r = await pairPost("/pair", { browser: browserName(), from: browserId }).catch(() => null);
  if (!r) return linked("closed");
  if (r.status === 401) return linked("old");
  if (r.status === 403 && chrome.runtime.getManifest().update_url) return linked("refused", { error: "This Alter app is too old. Update Alter in its Settings, then click Connect." });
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
    const r = await post("/chat/do", { do: "hello", id: crypto.randomUUID() }, 5000).catch(() => null);
    return linked(!r ? "closed" : r.unpaired ? "unpaired" : !r.proof ? "mismatch" : r.status === 404 ? "old" : "connected");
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
  void syncButtons(true);
  return linked("connected");
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  createMenus();
  if (reason === "install" && !(await chrome.storage.local.get("token")).token) chrome.tabs.create({ url: chrome.runtime.getURL("options.html") + "#welcome" });
});
chrome.runtime.onStartup.addListener(createMenus);

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "alter-share-tab", title: "Let Alter use this tab", contexts: ["page", "selection", "link", "image", "editable"] });
  });
}
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "alter-share-tab" && tab?.id != null) void shareTab(tab.id);
});

let updateWaits = false;
chrome.runtime.onUpdateAvailable.addListener(() => {
  updateWaits = true;
});

async function stale() {
  const { version_name: loaded, update_url: store } = chrome.runtime.getManifest();
  if (store) return updateWaits;
  if (loaded) {
    const now = await fetch(chrome.runtime.getURL("manifest.json"), { cache: "no-store" }).then((r) => r.json()).catch(() => null);
    return !!now && now.version_name !== loaded;
  }
  const r = await bridge("/ext-version", { signal: AbortSignal.timeout(3000) }).catch(() => null);
  const v = r?.ok && r.body.version;
  if (!v) return false;
  const { loadedVersion } = await chrome.storage.session.get("loadedVersion");
  if (!loadedVersion) await chrome.storage.session.set({ loadedVersion: v });
  if (!loadedVersion || loadedVersion === v) return false;
  const { reloadedAt } = await chrome.storage.local.get("reloadedAt");
  return !reloadedAt || Date.now() - reloadedAt > 120_000;
}

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== TABS_ALARM) return;
  void syncButtons();
  if (!(await stale())) return;
  if (panelOpen()) return tellAll({ type: "updated" });
  if (running.size || (await chrome.storage.session.get(PAIR))[PAIR]) return;
  await chrome.storage.local.set({ reloadedAt: Date.now() });
  chrome.runtime.reload();
});

const OWN = ["tabs-stop", "tabs-working", "tabs-sign-removed", "button"];

async function permitted(msg, sender) {
  if (sender.id !== chrome.runtime.id || !sender.url || !msg) return false;
  if (ownPage(sender)) return !["buttons", "button"].includes(msg.type);
  return ["buttons", "button"].includes(msg.type) && (await namedSite(sender)) !== null;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (OWN.includes(msg?.type)) return;
  void answer(msg, sender).then(reply, () => reply({ ok: false, error: "Alter is not open. Open it on this computer." }));
  return true;
});

async function answer(msg, sender) {
  if (!(await permitted(msg, sender))) return { ok: false, error: "This page cannot use that Alter action." };
  await tabsReady;
  switch (msg.type) {
    case "panel-share":
      if (msg.read) return sharePage(msg);
      takeBack(msg.chat);
      return { ok: true };
    case "panel-site":
      return answerSite(msg);
    case "pair":
      return askPair();
    case "pair-state":
      return pairState();
    case "pair-end":
      return endPair(msg.same === true);
    case "buttons":
      return { ok: true, panels: await buttonsFor(sender) };
    case "update": {
      const r = await post("/update", {}, 180_000);
      return r.body.ok ? { ok: true, data: r.body } : { ok: false, error: r.body.error || hint(r), url: r.body.url };
    }
  }
  return { ok: false, error: `Unknown request type: ${msg.type}` };
}

function hint(r) {
  if (r.unpaired) return "Not connected to Alter. Click Connect above.";
  if (r.status === 401) return "This browser is no longer connected to Alter. Click Connect above.";
  return `Alter answered with error ${r.status}.`;
}
