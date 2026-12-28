const TABS_ALARM = "alter-tabs";
const GROUP_TITLE = "Alter";
const SITES = "tabOrigins";
const SITE_ASKS = "tabSiteAsks";
const TAB_STATE = "tabState";
const TAB_IDLE = 5 * 60_000;
const STOPPED = "The user pressed Stop in their browser. Do not use the browser again until they write to you. Say what you did and what is left.";

importScripts("tabs-attach.js", "tabs-page.js", "tabs-input.js", "tabs-watch.js", "tabs-tools.js");

let chats = {};
let opened = {};
let browserId = "";
let tabPolling = false;
const running = new Map();
const lines = new Map();

const tabsReady = (async () => {
  const kept = (await chrome.storage.session.get(TAB_STATE))[TAB_STATE] || {};
  chats = kept.chats || {};
  opened = kept.opened || {};
  loadRefs(kept.refs || []);
  browserId = (await chrome.storage.local.get("browserId")).browserId || crypto.randomUUID();
  await chrome.storage.local.set({ browserId });
  await releaseLeftTabs();
  for (const id of kept.running || []) {
    await sendResult({ id, ok: false, error: "Alter's browser extension restarted while it did this, so it may be half done. Read the page to see where it is, then go on." });
  }
})();

function saveTabState() {
  return chrome.storage.session.set({ [TAB_STATE]: { chats, opened, refs: keptRefs(), running: [...running.keys()] } });
}

const chatOf = (ctx) => (chats[ctx.chat] ||= {});

function endCommand(ctx, message) {
  if (ctx.ended) return;
  ctx.ended = new Error(message);
  ctx.abort(ctx.ended);
}

function endOnTab(tabId, message) {
  for (const ctx of running.values()) if (ctx.tab === tabId && !ctx.closing) endCommand(ctx, message);
}

function checkOpen(ctx) {
  if (ctx.ended) throw ctx.ended;
}

const during = (ctx, work) => Promise.race([work, ctx.aborted]);

async function sleep(ctx, ms) {
  checkOpen(ctx);
  await during(ctx, new Promise((r) => setTimeout(r, ms)));
}

function stopChats(tabId) {
  const names = Object.keys(chats).filter((chat) => tabId == null || chats[chat].last === tabId || opened[tabId] === chat);
  for (const ctx of running.values()) if (tabId == null || ctx.tab === tabId) names.push(ctx.chat);
  for (const chat of new Set(names)) {
    const live = [...running.values()].filter((ctx) => ctx.chat === chat);
    (chats[chat] ||= {}).stopped = { turn: live.length ? live[0].turn : chats[chat].turn, at: Date.now() };
    for (const ctx of live) endCommand(ctx, STOPPED);
  }
  void saveTabState();
}

function requireGoing(ctx) {
  const { stopped } = chatOf(ctx);
  if (stopped && stopped.turn === ctx.turn && (ctx.turn || Date.now() - stopped.at < TAB_IDLE)) throw new Error(STOPPED);
  delete chatOf(ctx).stopped;
  chatOf(ctx).turn = ctx.turn;
}

async function alterGroups() {
  return chrome.tabGroups.query({ title: GROUP_TITLE });
}

async function alterTabs() {
  const groups = await alterGroups();
  return (await Promise.all(groups.map((g) => chrome.tabs.query({ groupId: g.id })))).flat();
}

let grouping = Promise.resolve();
function addToGroup(tabId) {
  const work = grouping.then(async () => {
    const { windowId, groupId } = await chrome.tabs.get(tabId);
    const groups = await alterGroups();
    if (groups.some((g) => g.id === groupId)) return;
    const here = groups.find((g) => g.windowId === windowId);
    if (here) return chrome.tabs.group({ groupId: here.id, tabIds: [tabId] });
    const id = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } });
    await chrome.tabGroups.update(id, { title: GROUP_TITLE, color: "grey" });
  });
  grouping = work.catch(() => {});
  return work;
}

function siteOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

async function allowedSites() {
  return (await chrome.storage.local.get(SITES))[SITES] || [];
}

async function allowSite(origin) {
  const list = await allowedSites();
  if (!list.includes(origin)) await chrome.storage.local.set({ [SITES]: [...list, origin] });
}

async function siteAllowed(url) {
  const origin = siteOf(url);
  return !!origin && (await allowedSites()).includes(origin);
}

async function askSite(ctx, origin) {
  const asks = (await chrome.storage.session.get(SITE_ASKS))[SITE_ASKS] || {};
  const ask = asks[origin] || {};
  if (ask.denied && Date.now() - ask.denied < 600_000) return "deny";
  let open = ask.window != null && (await chrome.windows.get(ask.window).catch(() => null));
  if (!open) {
    open = await chrome.windows.create({ url: chrome.runtime.getURL("allow.html") + "#" + encodeURIComponent(origin), type: "popup", width: 440, height: 260, focused: true });
    asks[origin] = { window: open.id };
    await chrome.storage.session.set({ [SITE_ASKS]: asks });
  }
  for (let i = 0; i < 50; i++) {
    await sleep(ctx, 500);
    if ((await allowedSites()).includes(origin)) return "allow";
    const now = ((await chrome.storage.session.get(SITE_ASKS))[SITE_ASKS] || {})[origin] || {};
    if (now.denied) return "deny";
    if (!(await chrome.windows.get(open.id).catch(() => null))) return "closed";
  }
  return "waiting";
}

async function requireSite(ctx, url) {
  const origin = siteOf(url);
  if (!origin) throw new Error(`Alter can only use http and https pages, not ${String(url).slice(0, 80)}. Use navigate with a web address.`);
  if ((await allowedSites()).includes(origin)) return;
  const answer = await askSite(ctx, origin);
  if (answer === "allow") return;
  if (answer === "deny") throw new Error(`The user did not allow Alter to use ${origin}. Do not try this site again unless the user asks for it.`);
  throw new Error(`The user has not allowed ${origin} yet. A window in their browser asks them to allow it. Ask the user to answer it, then try again.`);
}

async function movedAway(ctx) {
  const { url } = await chrome.tabs.get(ctx.tab);
  if (await siteAllowed(url)) return null;
  return { text: `Tab ${ctx.tab} is now on ${siteOf(url) || String(url).slice(0, 80)}, which the user has not allowed Alter to use. The next command on this tab asks them.` };
}

async function shareTab(tabId) {
  const origin = siteOf((await chrome.tabs.get(tabId)).url);
  if (origin) await allowSite(origin);
  await addToGroup(tabId);
  pollTabs();
}

async function useTab(ctx, { anySite, act } = {}) {
  const { args } = ctx;
  const tabs = await alterTabs();
  const last = chatOf(ctx).last;
  const want = args.tab != null ? Number(args.tab) : last;
  let tab = tabs.find((t) => t.id === want);
  if (!tab && args.tab != null) throw new Error(`Tab ${args.tab} is closed or no longer shared with Alter. Call tabs_list.`);
  const mine = tabs.filter((t) => opened[t.id] === ctx.chat || !opened[t.id]);
  if (!tab && act && mine.length) {
    throw new Error(last == null
      ? "Say which tab to use. Call tabs_list, read the page you want, then try again with its tab id."
      : "The tab you used last is closed or no longer shared with Alter. Call tabs_list, read the page you want, then try again with its tab id.");
  }
  tab = tab || mine.find((t) => t.active) || mine[0];
  if (!tab) throw new Error("No tab is shared with this chat yet. Use tab_open with a URL, or ask the user to click the Alter extension button on a tab and choose \"Let Alter use this tab\".");
  ctx.tab = tab.id;
  if (!anySite) {
    if (crashed.has(tab.id)) throw new Error(`The page in tab ${tab.id} crashed. Use navigate to load it again.`);
    await requireSite(ctx, tab.url);
    if (tab.discarded || tab.status === "unloaded") {
      await chrome.tabs.reload(tab.id);
      await settle(ctx);
    }
  }
  chatOf(ctx).last = tab.id;
  showSign(tab.id);
  return tab;
}

async function settle(ctx) {
  for (let i = 0; i < 40; i++) {
    if ((await chrome.tabs.get(ctx.tab)).status === "complete") break;
    await sleep(ctx, 250);
  }
  await sleep(ctx, 300);
}

async function runCommand(ctx, cmd) {
  checkOpen(ctx);
  requireGoing(ctx);
  const tool = Object.hasOwn(TOOLS, cmd.tool) ? TOOLS[cmd.tool] : null;
  if (!tool) throw new Error(`Unknown browser tool ${cmd.tool}.`);
  return tool(ctx);
}

function withNotes(ctx, text) {
  return [...ctx.notes, text].filter(Boolean).join("\n\n");
}

async function serveCommand(cmd) {
  const ack = await postBridge("/browser/result", { id: cmd.id, started: true, browser: browserId });
  if (!ack?.ok || !ack.body.ok || running.has(cmd.id)) return;
  const ctx = { id: cmd.id, chat: String(cmd.chat || ""), turn: String(cmd.turn || ""), args: cmd.args || {}, files: cmd.files, tab: null, notes: [], popups: [], ended: null };
  ctx.aborted = new Promise((_, fail) => (ctx.abort = fail));
  ctx.aborted.catch(() => {});
  ctx.deadline = Date.now() + Math.min(Number(cmd.limit) || 40_000, 46_000);
  const timer = setTimeout(() => endCommand(ctx, "The browser did not finish this in time. The page may be slow, or a question from Alter may be open in the user's browser. Read the page to see where it is before you try again."), ctx.deadline - Date.now());
  running.set(cmd.id, ctx);
  await saveTabState();
  const before = lines.get(ctx.chat) || Promise.resolve();
  const work = before.then(() => during(ctx, runCommand(ctx, cmd)));
  const settled = work.catch(() => {});
  lines.set(ctx.chat, settled);
  const out = await during(ctx, work).then(
    (result) => ({ ok: true, result: { ...result, text: withNotes(ctx, result.text) } }),
    (e) => ({ ok: false, error: withNotes(ctx, plainError(e)) }),
  );
  clearTimeout(timer);
  running.delete(cmd.id);
  endCommand(ctx, "This command is over.");
  if (lines.get(ctx.chat) === settled) lines.delete(ctx.chat);
  if (ctx.tab != null) lastUse.set(ctx.tab, Date.now());
  await saveTabState();
  await sendResult({ id: cmd.id, ...out });
}

function postBridge(path, body) {
  return bridge(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) }).catch(() => null);
}

async function sendResult(result) {
  for (let i = 0; i < 2; i++) if (await postBridge("/browser/result", result)) return;
}

async function pollTabs() {
  if (tabPolling) return;
  tabPolling = true;
  const keep = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    await tabsReady;
    for (;;) {
      const r = await postBridge("/browser/next", { browser: browserId });
      if (!r || !r.ok) break;
      if (r.body?.id) void serveCommand(r.body);
    }
  } finally {
    clearInterval(keep);
    tabPolling = false;
  }
}

chrome.tabs.onRemoved.addListener(async (id) => {
  await tabsReady;
  endOnTab(id, `Tab ${id} was closed.`);
  forgetTab(id);
  delete opened[id];
  for (const chat of Object.values(chats)) if (chat.last === id) chat.last = -1;
  void saveTabState();
});
chrome.tabs.onReplaced.addListener(async (now, was) => {
  await tabsReady;
  if (opened[was] !== undefined) opened[now] = opened[was];
  delete opened[was];
  for (const chat of Object.values(chats)) if (chat.last === was) chat.last = now;
  forgetTab(was);
  void saveTabState();
});
chrome.tabs.onCreated.addListener((tab) => {
  for (const ctx of running.values()) {
    if (!(ctx.opensUntil > Date.now())) continue;
    ctx.opensUntil = 0;
    opened[tab.id] = ctx.chat;
    ctx.notes.push(`The page opened a new tab, ${tab.id}. Use tab: ${tab.id} to work in it.`);
    ctx.popups.push(addToGroup(tab.id).catch(() => {}));
  }
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === "complete" && [...running.values()].some((ctx) => ctx.tab === id)) showSign(id);
});
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === "tabs-stop" && sender.id === chrome.runtime.id) stopChats(sender.tab ? sender.tab.id : null);
});

chrome.alarms.create(TABS_ALARM, { periodInMinutes: 0.5, delayInMinutes: 0.1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== TABS_ALARM) return;
  pollTabs();
  releaseIdleTabs();
});
chrome.runtime.onStartup.addListener(() => pollTabs());
chrome.runtime.onInstalled.addListener(() => pollTabs());
