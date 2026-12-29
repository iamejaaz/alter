const WAIT = 3000;
const ORDERS = "panelOrders";
const START_KEPT = 60_000;

const windows = new Map();
const views = new Map();
let failures = 0;
let orders = {};
const ordersReady = chrome.storage.session.get(ORDERS).then((kept) => (orders = { ...kept[ORDERS], ...orders }));

const of = (id) => windows.get(id) || windows.set(id, { port: null, seen: false, opening: null, closing: 0, timer: 0, extra: null, extraPort: null }).get(id);

function ownPage(sender) {
  if (sender?.id !== chrome.runtime.id) return null;
  const address = String(sender.url || "").split(/[?#]/)[0];
  return ["options.html", "panel.html"].find((page) => address === chrome.runtime.getURL(page)) || null;
}

chrome.action.onClicked.addListener((tab) => openPanel(tab.windowId, true));

function shut(w) {
  w.closing = Date.now();
  w.port.postMessage({ type: "toggle" });
}

function openPanel(id, toggle) {
  const w = of(id);
  if (w.opening) return;
  if (w.extra != null) return void (toggle ? chrome.windows.remove(w.extra) : chrome.windows.update(w.extra, { focused: true }));
  if (toggle && w.closing && Date.now() - w.closing < 1000) return;
  if (w.port && w.seen) return void (toggle && shut(w));
  w.opening = { toggle, at: Date.now() };
  if (w.port || failures > 1 || !chrome.sidePanel?.open) return void openWindow(id);
  const failed = () => {
    failures++;
    void openWindow(id);
  };
  chrome.sidePanel.open({ windowId: id }).then(() => {
    if (w.opening) w.timer = setTimeout(failed, WAIT);
  }, failed);
}

async function openWindow(id) {
  const w = of(id);
  const made = await chrome.windows.create({ url: `${chrome.runtime.getURL("panel.html")}#window=${id}`, type: "popup", width: 420, height: 720 }).catch(() => null);
  const late = !w.opening;
  w.opening = null;
  if (!made) return;
  if (late && w.seen) return void chrome.windows.remove(made.id).catch(() => {});
  w.extra = made.id;
}

function panelState(port, m) {
  const w = of(m.windowId);
  const was = w.opening;
  if (m.extra) {
    w.extraPort = port;
    w.extra = port.sender.tab.windowId;
    if (!was || m.since >= was.at - 50) return;
    clearTimeout(w.timer);
    w.opening = null;
    if (was.toggle) chrome.windows.remove(w.extra).catch(() => {});
    return;
  }
  w.port = port;
  if (!m.visible) return;
  clearTimeout(w.timer);
  w.opening = null;
  w.seen = true;
  failures = 0;
  if (w.extra != null) {
    chrome.windows.remove(w.extra).catch(() => {});
    w.extra = null;
  }
  if (was?.toggle && m.since < was.at - 50) shut(w);
}

chrome.runtime.onConnect.addListener((port) => {
  const { sender } = port;
  if (port.name !== "panel" || sender?.id !== chrome.runtime.id || String(sender.url).split("#")[0] !== chrome.runtime.getURL("panel.html")) return port.disconnect();
  port.onMessage.addListener((m) => {
    if (m?.type !== "state") return;
    const before = views.get(port);
    views.set(port, { ...m, other: before?.other });
    panelState(port, m);
    void viewChanged(port, before, m);
  });
  port.onDisconnect.addListener(() => {
    const last = views.get(port);
    views.delete(port);
    for (const w of windows.values()) {
      if (w.port === port) Object.assign(w, { port: null, seen: false, closing: 0 });
      if (w.extraPort === port) w.extraPort = null;
    }
    void viewChanged(port, last, null);
  });
});

chrome.windows.onRemoved.addListener((id) => {
  for (const w of windows.values()) if (w.extra === id) w.extra = null;
  windows.delete(id);
});

const chatShown = (chat) => [...views.values()].some((view) => view.chat === chat);
const panelOpen = () => views.size > 0;

async function viewChanged(port, before, now) {
  await tabsReady;
  if (now?.chat) (chats[now.chat] ||= {}).window = now.windowId;
  const moved = before?.chat !== now?.chat;
  if (before?.chat && moved && before.running === false) chatEnded(before.chat);
  if (now?.chat && now.running === false && (moved || before.running !== false)) {
    worked.delete(now.chat);
    turnOver(now.chat);
  }
  if (now && moved) tellSites(now.chat, port);
  showBadge();
  if (now) await hand(now.windowId);
}

const say = (port, message) => {
  try {
    port.postMessage(message);
  } catch {}
};

function tellSites(chat, only) {
  const asks = (turns[chat]?.asks || []).map(({ askId, origin, title }) => ({ askId, chat, origin, title }));
  for (const [port, view] of views) if (view.chat === chat && (!only || port === only)) say(port, { type: "sites", asks });
}

const tellAll = (message) => views.forEach((view, port) => say(port, message));

const windowOf = (chat) => [...views.values()].find((view) => view.chat === chat)?.windowId ?? chats[chat]?.window;

async function order(windowId, message) {
  await ordersReady;
  (orders[windowId] ||= []).push({ at: Date.now(), message });
  await hand(windowId);
}

async function hand(windowId) {
  await ordersReady;
  const w = of(windowId);
  const port = w.port && w.seen ? w.port : w.extraPort;
  const list = orders[windowId];
  if (!list?.length) return;
  if (port && views.has(port) && !w.closing) {
    delete orders[windowId];
    for (const { at, message } of list) if (message.type !== "start" || Date.now() - at < START_KEPT) say(port, message);
  }
  await chrome.storage.session.set({ [ORDERS]: orders });
}

let badge;
function showBadge() {
  const shown = new Map();
  for (const view of views.values()) if (view.visible && view.chat) shown.set(view.chat, view.asks || 0);
  const seen = [...shown.values()].reduce((a, b) => a + b, 0);
  const waiting = askCount > seen || openAsks().some((ask) => !shown.has(ask.chat));
  const text = waiting ? "!" : isWorking() ? "On" : "";
  for (const [port, view] of views) {
    const other = isWorking(view.chat);
    if (view.other === other) continue;
    view.other = other;
    say(port, { type: "working", other });
  }
  if (text === badge) return;
  badge = text;
  void chrome.action.setBadgeBackgroundColor({ color: "#3a3a3a" });
  void chrome.action.setBadgeText({ text });
  void chrome.action.setTitle({ title: waiting ? "Alter is waiting for your answer." : text ? "Alter is using your browser. Open Alter to stop it." : chrome.runtime.getManifest().action.default_title });
}
