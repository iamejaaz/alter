const BUTTONS = "alter-panels";
const SITE_NAME = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const filled = (value) => typeof value === "string" && value.trim() !== "";

function keptPanels(saved) {
  if (!Array.isArray(saved?.panels)) return null;
  const good = (panel) => filled(panel?.key) && filled(panel.path) && Array.isArray(panel.sites) && panel.sites.length && panel.sites.every((site) => SITE_NAME.test(site)) && Array.isArray(panel.start) && panel.start.length && panel.start.every((one) => filled(one?.id) && filled(one.label));
  return { panels: saved.panels.filter(good).map(({ key, sites, path, start }) => ({ key, sites, path, start: start.slice(0, 3).map(({ id, label }) => ({ id, label })) })), dropped: (saved.dropped || []).filter(filled) };
}

const savedPanels = async () => (await chrome.storage.local.get("panels")).panels?.panels || [];
const sitesOf = (panels) => [...new Set(panels.flatMap((panel) => panel.sites))].sort();

let registering = Promise.resolve();
function registerButtons(panels) {
  const work = registering.then(async () => {
    const matches = sitesOf(panels).map((site) => `${site}/*`);
    const [now] = await chrome.scripting.getRegisteredContentScripts({ ids: [BUTTONS] });
    if (!matches.length) return now && chrome.scripting.unregisterContentScripts({ ids: [BUTTONS] });
    if (now && [...now.matches].sort().join() === matches.join()) return;
    const script = { id: BUTTONS, matches, js: ["base.js", "buttons.js"], runAt: "document_idle", persistAcrossSessions: true };
    await (now ? chrome.scripting.updateContentScripts([script]) : chrome.scripting.registerContentScripts([script]));
  });
  registering = work.catch(() => {});
  return work;
}

async function addToOpenTabs(sites) {
  if (!sites.length) return;
  const tabs = await chrome.tabs.query({ url: sites.map((site) => `${site}/*`) });
  for (const tab of tabs) chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["base.js", "buttons.js"] }).catch(() => {});
}

let syncedAt = 0;
async function syncButtons(now) {
  if (!now && Date.now() - syncedAt < 55_000) return;
  syncedAt = Date.now();
  await cleaned;
  const r = await bridge("/panels", { signal: AbortSignal.timeout(5000) }).catch(() => null);
  const next = r?.ok && keptPanels(r.body);
  if (!next) return;
  const before = (await chrome.storage.local.get("panels")).panels;
  if (JSON.stringify(before) !== JSON.stringify(next)) await chrome.storage.local.set({ panels: next });
  await registerButtons(next.panels);
  const had = sitesOf(before?.panels || []);
  await addToOpenTabs(sitesOf(next.panels).filter((site) => !had.includes(site)));
}

async function namedSite(sender) {
  if (sender.frameId !== 0) return null;
  const { origin } = new URL(sender.url);
  if (sender.origin && sender.origin !== origin) return null;
  return (await savedPanels()).some((panel) => panel.sites.includes(origin)) ? origin : null;
}

async function buttonsFor(sender) {
  const { origin } = new URL(sender.url);
  return (await savedPanels()).filter((panel) => panel.sites.includes(origin)).map(({ key, path, start }) => ({ key, path, start }));
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== "button" || sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab || ownPage(sender)) return;
  openPanel(sender.tab.windowId, false);
  void startFromPage(msg, sender);
});

async function startFromPage({ key, action }, sender) {
  const { origin, pathname } = new URL(sender.tab.url || sender.url);
  if ((await namedSite(sender)) !== origin) return;
  const panel = (await savedPanels()).find((one) => one.key === key && one.sites.includes(origin));
  if (panel?.start.some((one) => one.id === action)) await order(sender.tab.windowId, { type: "start", key, action, tabId: sender.tab.id, origin, path: pathname });
}

chrome.runtime.onInstalled.addListener(async () => {
  await cleaned;
  await addToOpenTabs(sitesOf(await savedPanels()));
});
