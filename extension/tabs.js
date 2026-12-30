const TABS_ALARM = "alter-tabs";
const GROUP_TITLE = "Alter";
const SITES = "tabOrigins";
const SITE_ASKS = "tabSiteAsks";
const TAB_STATE = "tabState";
const TAB_IDLE = 5 * 60_000;
const WORK_SHOWN = 20_000;
const STOPPED = "The user pressed Stop in their browser. Do not use the browser again until they write to you. Say what you did and what is left.";

importScripts("tabs-attach.js", "tabs-page.js", "tabs-input.js", "tabs-watch.js", "tabs-script.js", "tabs-tools.js", "tabs-panel.js");

let chats = {};
let opened = {};
let given = {};
let turns = {};
let askCount = 0;
let browserId = "";
let tabPolling = false;
const running = new Map();
const lines = new Map();

const tabsReady = (async () => {
  const kept = (await chrome.storage.session.get(TAB_STATE))[TAB_STATE] || {};
  chats = kept.chats || {};
  opened = kept.opened || {};
  given = kept.given || {};
  turns = kept.turns || {};
  loadRefs(kept.refs || []);
  for (const [id, size] of kept.viewports || []) viewports.set(id, size);
  showBadge();
  browserId = (await chrome.storage.local.get("browserId")).browserId || crypto.randomUUID();
  await chrome.storage.local.set({ browserId });
  await releaseLeftTabs();
  for (const id of kept.running || []) {
    await sendResult({ id, ok: false, error: "Alter's browser extension restarted while it did this, so it may be half done. Read the page to see where it is, then go on." });
  }
})();

function saveTabState() {
  return chrome.storage.session.set({ [TAB_STATE]: { chats, opened, given, turns, refs: keptRefs(), viewports: [...viewports], running: [...running.keys()] } });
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

function stopChats({ tab, chat: only } = {}) {
  const names = Object.keys(chats).filter((chat) => (tab == null && !only) || chat === only || (tab != null && (chats[chat].last === tab || opened[tab] === chat || given[tab]?.chat === chat)));
  for (const ctx of running.values()) if ((tab == null && !only) || ctx.chat === only || ctx.tab === tab) names.push(ctx.chat);
  for (const chat of new Set(names)) {
    const live = [...running.values()].filter((ctx) => ctx.chat === chat);
    if (tab != null && (given[tab]?.chat === chat || live.some((ctx) => ctx.panel))) void stopInAlter(chat);
    (chats[chat] ||= {}).stopped = { turn: live.length ? live[0].turn : chats[chat].turn, at: Date.now() };
    for (const ctx of live) endCommand(ctx, STOPPED);
    worked.delete(chat);
    turnOver(chat);
  }
  void saveTabState();
}

function requireGoing(ctx) {
  const { stopped } = chatOf(ctx);
  if (stopped && stopped.turn === ctx.turn && !(ctx.wrote > stopped.at) && (ctx.turn || Date.now() - stopped.at < TAB_IDLE)) throw new Error(STOPPED);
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

function webAddress(url) {
  const text = String(url ?? "").trim();
  if (!text || /^[a-z][a-z\d+.-]*:(?!\d)/i.test(text)) return text;
  return `${/^(localhost|[\w.-]+\.localhost|\d+(\.\d+){3}|\[[\da-f:]+\])([:/?#]|$)/i.test(text) ? "http" : "https"}://${text}`;
}

async function allowedSites() {
  return (await chrome.storage.local.get(SITES))[SITES] || [];
}

async function allowSite(origin) {
  const list = await allowedSites();
  if (!list.includes(origin)) await chrome.storage.local.set({ [SITES]: [...list, origin] });
}

async function allowedFor(ctx, tabId, url) {
  const origin = siteOf(url);
  if (!origin) return false;
  if (!ctx.panel) return (await allowedSites()).includes(origin);
  const own = given[tabId];
  const yes = onceFor(ctx).filter((o) => o.origin === origin);
  if (own?.chat === ctx.chat) return own.origin === origin || yes.length > 0;
  return yes.some((o) => o.tab === (tabId ?? null));
}

async function askSite(ctx, origin) {
  const asks = (await chrome.storage.session.get(SITE_ASKS))[SITE_ASKS] || {};
  const ask = asks[origin] || {};
  if (ask.denied && Date.now() - ask.denied < 600_000) return "deny";
  let open = ask.window != null && (await chrome.windows.get(ask.window).catch(() => null));
  if (!open) {
    open = await chrome.windows.create({ url: chrome.runtime.getURL("allow.html") + "#" + encodeURIComponent(origin), type: "popup", width: 440, height: 260, focused: true });
  }
  const until = Math.min(Date.now() + 25_000, ctx.deadline);
  asks[origin] = { window: open.id, until };
  await chrome.storage.session.set({ [SITE_ASKS]: asks });
  do {
    await sleep(ctx, 500);
    if ((await allowedSites()).includes(origin)) return "allow";
    const now = ((await chrome.storage.session.get(SITE_ASKS))[SITE_ASKS] || {})[origin] || {};
    if (now.denied) return "deny";
    if (!(await chrome.windows.get(open.id).catch(() => null))) return "closed";
  } while (Date.now() < until);
  return "waiting";
}

async function requireSite(ctx, url, tabId = ctx.tab, title = "") {
  const origin = siteOf(url);
  if (!origin) throw new Error(`Alter can only use http and https pages, not ${url ? String(url).slice(0, 80) : "the one in this tab"}. Give the full address, starting with https://`);
  if (await allowedFor(ctx, tabId, url)) return;
  const answer = ctx.panel ? await askInPanel(ctx, origin, tabId, title) : await askSite(ctx, origin);
  if (answer === "allow") return;
  if (answer === "deny") throw new Error(`The user did not allow Alter to use ${origin}. Do not try this site again unless the user asks for it.`);
  if (answer === "unseen") throw new Error("The user has not answered yet. Ask them to open this chat in the Alter panel of the browser and answer there, then try again.");
  throw new Error("The user has not answered yet. Ask them to answer it, then try again.");
}

async function movedAway(ctx) {
  const { url } = await chrome.tabs.get(ctx.tab);
  if (await allowedFor(ctx, ctx.tab, url)) return null;
  return { text: `Tab ${ctx.tab} is now on ${siteOf(url) || "a page that is not a website"}, which the user has not allowed Alter to use. The next command on this tab asks them.` };
}

async function shareTab(tabId) {
  const origin = siteOf((await chrome.tabs.get(tabId)).url);
  if (origin) await allowSite(origin);
  delete opened[tabId];
  await saveTabState();
  await addToGroup(tabId);
  pollTabs();
}

function requireApproved(ctx, url) {
  if (ctx.site && siteOf(url) !== ctx.site) throw new Error(`The user said yes for ${ctx.site}, but tab ${ctx.tab} is now on ${siteOf(url) || "another page"}, so nothing was done. Ask again if it is still needed.`);
}

const othersTab = (ctx, tabId) => opened[tabId] !== undefined && opened[tabId] !== ctx.chat;

async function useTab(ctx, { anySite, act } = {}) {
  const tab = ctx.panel ? await pickPanelTab(ctx, act) : await pickTab(ctx, act);
  ctx.tab = tab.id;
  if (act) requireApproved(ctx, tab.url);
  if (!anySite) {
    if (crashed.has(tab.id)) throw new Error(`The page in tab ${tab.id} crashed. Use navigate to load it again.`);
    await requireSite(ctx, tab.url);
    if (tab.discarded || tab.status === "unloaded") {
      await chrome.tabs.reload(tab.id);
      await settle(ctx);
    }
  }
  chatOf(ctx).last = tab.id;
  await during(ctx, showSign(tab.id));
  return tab;
}

async function pickTab(ctx, act) {
  const { args } = ctx;
  const tabs = await alterTabs();
  const last = chatOf(ctx).last;
  const want = args.tab != null ? Number(args.tab) : last;
  let tab = tabs.find((t) => t.id === want);
  if (!tab && args.tab != null) throw new Error(`Tab ${args.tab} is closed or no longer shared with Alter. Call tabs_list.`);
  if (tab && othersTab(ctx, tab.id)) throw new Error(`Another chat opened tab ${tab.id}, so this chat cannot use it. Open the page with tab_open, or ask the user to right click that page and choose "Let Alter use this tab".`);
  const mine = tabs.filter((t) => opened[t.id] === ctx.chat || !opened[t.id]);
  if (!tab && act && mine.length) {
    throw new Error(last == null
      ? "Say which tab to use. Call tabs_list, read the page you want, then try again with its tab id."
      : "The tab you used last is closed or no longer shared with Alter. Call tabs_list, read the page you want, then try again with its tab id.");
  }
  tab = tab || mine.find((t) => t.active) || mine[0];
  if (!tab) throw new Error("No tab is shared with this chat yet. Use tab_open with a URL, or ask the user to right click a page and choose \"Let Alter use this tab\".");
  return tab;
}

async function settle(ctx) {
  if (!attached.has(ctx.tab)) {
    for (let i = 0; i < 40 && (await chrome.tabs.get(ctx.tab)).status !== "complete"; i++) await sleep(ctx, 250);
    return sleep(ctx, 300);
  }
  await sleep(ctx, 300);
  const load = () => loads.get(ctx.tab);
  if (!load() || load().at < ctx.since) return;
  for (let i = 0; i < 100 && !load()?.ready; i++) await sleep(ctx, 100);
  for (let i = 0; i < 20 && !load()?.done; i++) await sleep(ctx, 100);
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
  const ctx = { id: cmd.id, chat: String(cmd.chat || ""), turn: String(cmd.turn || ""), wrote: Number(cmd.wrote) || 0, args: cmd.args || {}, files: cmd.files, site: cmd.site, panel: cmd.panel === true, target: cmd.target || null, tab: null, notes: [], popups: [], ended: null };
  ctx.aborted = new Promise((_, fail) => (ctx.abort = fail));
  ctx.aborted.catch(() => {});
  ctx.deadline = Date.now() + Math.min(Number(cmd.limit) || 40_000, 46_000);
  const timer = setTimeout(() => endCommand(ctx, "The browser did not finish this in time. The page may be slow, or a question from Alter may be open in the user's browser. Read the page to see where it is before you try again."), ctx.deadline - Date.now());
  running.set(cmd.id, ctx);
  chatOf(ctx).at = Date.now();
  if (ctx.panel && turns[ctx.chat]?.turn !== ctx.turn) {
    turnOver(ctx.chat);
    turns[ctx.chat] = { turn: ctx.turn, yes: [], no: [], asks: [] };
  }
  showWorking(ctx.chat);
  await saveTabState();
  const before = lines.get(ctx.chat) || Promise.resolve();
  const work = before.then(() => during(ctx, runCommand(ctx, cmd)));
  const settled = work.catch(() => {});
  lines.set(ctx.chat, settled);
  const out = await during(ctx, work).then(
    (result) => ({ ok: true, result: { ...result, text: withNotes(ctx, result.text) } }),
    (e) => ({ ok: false, error: [...(ctx.steps || []).map((p) => p.text), withNotes(ctx, plainError(e))].filter(Boolean).join("\n") }),
  );
  clearTimeout(timer);
  running.delete(cmd.id);
  if (chatOf(ctx).stopped) {
    worked.delete(ctx.chat);
    showBadge();
  } else showWorking(ctx.chat);
  endCommand(ctx, "This command is over.");
  if (lines.get(ctx.chat) === settled) lines.delete(ctx.chat);
  if (ctx.tab != null) lastUse.set(ctx.tab, Date.now());
  await saveTabState();
  await sendResult({ id: cmd.id, ...out });
}

const worked = new Map();
function showWorking(chat) {
  worked.set(chat, Date.now());
  showBadge();
  setTimeout(showBadge, WORK_SHOWN + 100);
}
const isWorking = (but) => [...running.values()].some((ctx) => ctx.chat !== but) || [...worked].some(([chat, at]) => chat !== but && Date.now() - at < WORK_SHOWN);

const postBridge = (path, body) => post(path, body).catch(() => null);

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
      const r = await postBridge("/browser/next", { browser: browserId, name: browserName(), copy: chrome.runtime.id, tools: Object.keys(TOOLS), asks: askCount });
      askCount = r?.ok ? r.body?.asks ?? askCount : 0;
      showBadge();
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
  delete given[id];
  dropAsksOf(id);
  for (const chat of Object.values(chats)) if (chat.last === id) chat.last = -1;
  void saveTabState();
});
chrome.tabs.onReplaced.addListener(async (now, was) => {
  await tabsReady;
  if (opened[was] !== undefined) opened[now] = opened[was];
  delete opened[was];
  if (given[was]) given[now] = given[was];
  delete given[was];
  for (const chat of Object.values(chats)) if (chat.last === was) chat.last = now;
  forgetTab(was);
  void saveTabState();
});
const fullUrl = (url) => (url && URL.canParse(url) ? new URL(url).href : "about:blank");
const liveOpens = (ctx) => (ctx.opens || []).filter((one) => one.until > Date.now());
async function openedByPage(ctx, { id, openerTabId }, opens) {
  let url;
  for (let i = 0; i < 25 && opens.length; i++) {
    const tab = await chrome.tabs.get(id);
    url = fullUrl(tab.pendingUrl || tab.url);
    if (url !== "about:blank" || opens.every((one) => one.url === url)) break;
    await new Promise((done) => setTimeout(done, 20));
  }
  const waiting = (one) => ctx.opens.includes(one);
  let match = opens.find((one) => one.url === url && waiting(one));
  if (!match && opens.length && openerTabId && openerTabId === ctx.tab && siteOf(url)) {
    await new Promise((done) => setTimeout(done, 200));
    match = opens.find(waiting);
  }
  if (match) ctx.opens = ctx.opens.filter((one) => one !== match);
  return !!match;
}
async function claimTab(ctx, tab, grouped) {
  if (!(await openedByPage(ctx, tab, liveOpens(ctx))) && !(grouped && (await chrome.tabs.get(ctx.tab)).groupId === tab.groupId)) return;
  if (opened[tab.id] !== undefined) return;
  opened[tab.id] = ctx.chat;
  if (ctx.panel) given[tab.id] = { chat: ctx.chat, origin: null, by: "open" };
  ctx.notes.push(`The page opened a new tab, ${tab.id}. Use tab: ${tab.id} to work in it.`);
  await addToGroup(tab.id);
}
chrome.tabs.onCreated.addListener((tab) => {
  for (const ctx of running.values()) {
    const grouped = ctx.since && tab.openerTabId != null && tab.groupId !== -1;
    if (grouped || liveOpens(ctx).length) ctx.popups.push(claimTab(ctx, tab, grouped).catch(() => {}));
  }
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.status === "complete" && [...running.values()].some((ctx) => ctx.tab === id)) showSign(id);
});
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  const own = ownPage(sender);
  if (msg?.type === "tabs-stop") {
    void tabsReady.then(() => {
      if (own) stopChats({ chat: own === "panel.html" ? msg.chat : undefined });
      else if (sender.tab) stopChats({ tab: sender.tab.id });
      showBadge();
    });
  }
  if (msg?.type === "tabs-working" && own) reply(isWorking());
  if (msg?.type === "tabs-sign-removed" && sender.tab && !own) {
    for (const ctx of running.values()) if (ctx.tab === sender.tab.id) ctx.notes.push("This page keeps removing the sign that tells the user Alter is using the tab. Tell the user, and say they can stop you in the Alter panel or in Alter.");
  }
});

chrome.alarms.create(TABS_ALARM, { periodInMinutes: 0.5, delayInMinutes: 0.1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== TABS_ALARM) return;
  pollTabs();
  releaseIdleTabs();
  dropIdleChats();
});
chrome.runtime.onStartup.addListener(() => pollTabs());
chrome.runtime.onInstalled.addListener(() => pollTabs());
